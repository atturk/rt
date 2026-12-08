"""Migrazione dei tipi fissi al registro configurabile, senza chiamate al modello."""
import copy
import json
from pathlib import Path

import yaml

LEGACY_TYPES = {'caso': 'caso-clinico', 'esercizio': 'esercizio'}
POSITIVE = {'caso': {'esplicito', 'adattabile'}, 'esercizio': {'svolto', 'continua'}}

LEGACY_ESERCIZIO_CHIEDI = (
    "Sei un docente universitario che prepara esercizi per verificare che lo studente sappia applicare un procedimento, non solo ricordare nozioni.\n"
    "Ricevi il testo di un'intera unità di una lezione (o di due unità consecutive) in cui viene svolto un esercizio o spiegato come si risolve una tipologia di esercizi. Il tuo compito è restituire l'esercizio da porre allo studente (di norma uno; più di uno solo se il testo svolge esercizi davvero distinti):\n"
    "1. La traccia riporta tutti i dati necessari e chiede il risultato e/o i passaggi chiave.\n"
    "2. Se il testo copre solo una parte dell'esercizio, chiedi quella parte.\n"
    "3. La soluzione attesa (pregenerated_material) riporta i passaggi e il risultato, ricavati dal testo; controlla i calcoli.\n"
    "4. Il tipo descrive l'esercizio in forma astratta: quali dati possono cambiare e in che intervalli, e il procedimento risolutivo valido per ogni variante.\n"
    "5. Non ripetere esercizi già presenti (te li elenco, se esistono).\n\n"
    "OUTPUT JSON RICHIESTO (conforme a RecallSpecialGenerationResult):\n"
    "{\"items\": [{\"question_text\": \"...\", \"pregenerated_material\": \"...\", \"unit_ids\": [\"5.1\", \"5.2\"],\n"
    "  \"tipo\": {\"scenario\": \"...\", \"variabili\": [{\"nome\": \"...\", \"valore\": \"...\", \"intervallo\": \"...\"}],\n"
    "           \"obiettivo\": \"...\", \"procedimento\": \"...\", \"esplicito\": true}}]}\n"
    "- question_text: la domanda completa da porre allo studente, con tutti i dati necessari.\n"
    "- pregenerated_material: la soluzione o il ragionamento atteso, passo per passo, basato ESCLUSIVAMENTE sul testo fornito; servirà per correggere la risposta.\n"
    "- unit_ids: le subunità (tra quelle fornite) da cui proviene il contenuto.\n"
    "- tipo: la versione astratta e riutilizzabile, da cui si genereranno varianti con valori diversi. variabili elenca i dati che possono cambiare, con il valore usato qui e un intervallo plausibile; procedimento descrive il ragionamento o i passaggi validi per ogni variante.\n"
    "Se non trovi materiale adatto restituisci {\"items\": []}. Non assegnare ID, stato o timestamp. Scrivi in italiano accademico."
)

OLD_ESERCIZIO_CHIEDI = (
    "Sei un docente universitario che prepara esercizi per verificare che lo studente sappia applicare un procedimento, non solo ricordare nozioni.\n"
    "Ricevi il testo di un'intera unità di una lezione (o di due unità consecutive) in cui viene svolto un esercizio o spiegato come si risolve una tipologia di esercizi. Il tuo compito è restituire l'esercizio da porre allo studente (di norma uno; più di uno solo se il testo svolge esercizi davvero distinti):\n"
    "1. La traccia riporta solo la situazione, i dati necessari e che cosa determinare (il risultato o la grandezza richiesta). Non indica il metodo, le formule, le leggi o i passaggi da usare, non suggerisce come impostare il problema e non aggiunge richieste di commento o confronto che non fanno parte dell'esercizio svolto nel testo.\n"
    "2. Se il testo copre solo una parte dell'esercizio, chiedi quella parte.\n"
    "3. La soluzione attesa (pregenerated_material) riporta i passaggi e il risultato, ricavati dal testo; controlla i calcoli.\n"
    "4. Il tipo descrive l'esercizio in forma astratta: quali dati possono cambiare e in che intervalli, e il procedimento risolutivo valido per ogni variante.\n"
    "5. Non ripetere esercizi già presenti (te li elenco, se esistono).\n\n"
    "OUTPUT JSON RICHIESTO (conforme a RecallSpecialGenerationResult):\n"
    "{\"items\": [{\"question_text\": \"...\", \"pregenerated_material\": \"...\", \"unit_ids\": [\"5.1\", \"5.2\"],\n"
    "  \"tipo\": {\"scenario\": \"...\", \"variabili\": [{\"nome\": \"...\", \"valore\": \"...\", \"intervallo\": \"...\"}],\n"
    "           \"obiettivo\": \"...\", \"procedimento\": \"...\", \"esplicito\": true}}]}\n"
    "- question_text: la domanda completa da porre allo studente, con tutti i dati necessari.\n"
    "- pregenerated_material: la soluzione o il ragionamento atteso, passo per passo, basato ESCLUSIVAMENTE sul testo fornito; servirà per correggere la risposta.\n"
    "- unit_ids: le subunità (tra quelle fornite) da cui proviene il contenuto.\n"
    "- tipo: la versione astratta e riutilizzabile, da cui si genereranno varianti con valori diversi. variabili elenca i dati che possono cambiare, con il valore usato qui e un intervallo plausibile; procedimento descrive il ragionamento o i passaggi validi per ogni variante.\n"
    "Se non trovi materiale adatto restituisci {\"items\": []}. Non assegnare ID, stato o timestamp. Scrivi in italiano accademico."
)

OLD_CASO_CHIEDI = (
    "Sei un docente universitario di area medica che prepara casi clinici per verificare la comprensione profonda degli studenti, non la memorizzazione di singole nozioni.\n"
    "Ricevi il testo di un'intera unità di una lezione (più subunità). Il tuo compito è restituire zero, uno o più casi clinici distinti:\n"
    "1. Se il docente presenta esplicitamente uno o più pazienti (es. più pazienti con parametri diversi che arrivano in pronto soccorso), crea un caso per ciascun paziente, fedele ai dati presentati, con esplicito=true.\n"
    "2. Se non ci sono pazienti espliciti ma il contenuto si presta (fisiopatologia, quadro diagnostico, parametri, terapia), costruisci un caso plausibile coerente con il testo, con esplicito=false.\n"
    "3. Il caso presenta il paziente (età, sintomi, segni, parametri o esami pertinenti) e termina con un quesito che richiede ragionamento: interpretare i dati, formulare una diagnosi, spiegare il meccanismo, scegliere e motivare un intervento.\n"
    "4. Non inventare nozioni assenti dal testo: i dati del caso devono poter essere interpretati con ciò che la lezione insegna.\n"
    "5. Non ripetere casi già presenti (te li elenco, se esistono): proponi pazienti o quesiti diversi.\n\n"
    "OUTPUT JSON RICHIESTO (conforme a RecallClinicalGenerationResult):\n"
    "{\"items\": [{\"question_text\": \"...\", \"unit_ids\": [\"5.1\", \"5.2\"],\n"
    "  \"tipo\": {\"scenario\": \"...\", \"variabili\": [{\"nome\": \"...\", \"valore\": \"...\", \"intervallo\": \"...\"}],\n"
    "           \"obiettivo\": \"...\", \"procedimento\": \"...\", \"esplicito\": true}}]}\n"
    "- question_text: traccia completa del caso con tutti i dati necessari, senza soluzione.\n"
    "- unit_ids: subunità fornite da cui proviene il caso.\n"
    "- tipo: struttura astratta per creare varianti; variabili plausibili e procedimento generale.\n"
    "Non generare pregenerated_material né una soluzione del caso. Se non trovi materiale adatto restituisci {\"items\": []}.\n"
    "Non assegnare ID, stato o timestamp. Scrivi in italiano accademico."
)

OLD_CASO_CERCA = (
    "Valuta un'intera sezione di una lezione universitaria riscritta: decidi se il docente presenta casi clinici o se il contenuto si presta a essere formulato come caso clinico per verificarne la comprensione. Il criterio è largo: in caso di dubbio tra nessuno e adattabile, scegli adattabile quando ci sono contenuti clinici applicabili a un paziente.\n"
    "Il docente presenta uno o più pazienti o situazioni cliniche concrete (ad esempio 'arriva in pronto soccorso un paziente con questi parametri').\n"
    "Nessun paziente esplicito, ma il contenuto (fisiopatologia, quadro diagnostico, parametri, terapia) si presta bene a essere formulato come caso clinico."
)

OLD_ESERCIZIO_CERCA = (
    "Valuta un'intera sezione di una lezione universitaria riscritta: decidi se contiene un esercizio effettivamente svolto o la spiegazione del procedimento di una tipologia di esercizi. Il criterio è stretto: una formula o un esempio teorico non bastano, servono passaggi risolutivi.\n"
    "Il docente svolge un esercizio (dati, passaggi, risultato) oppure spiega passo per passo come si risolve una tipologia di esercizi.\n"
    "La sezione prosegue un esercizio iniziato nella sezione precedente (passaggi successivi, conclusione o verifica dello stesso esercizio)."
)

OLD_QUERY_SQL_CHIEDI = "Proponi una query SQL da scrivere, con schema e dati sufficienti."
OLD_CODICE_CHIEDI = "Proponi un problema di programmazione basato sul testo."
OLD_TIMELINE_CHIEDI = "Chiedi di ricostruire gli eventi in ordine e motivare i collegamenti."
OLD_CLASSIFICAZIONE_CHIEDI = "Chiedi di classificare gli elementi e motivare le categorie."
OLD_DIMOSTRAZIONE_CHIEDI = "Chiedi di ricostruire una dimostrazione dal testo, con tutti i passaggi."

_OLD_CHIEDI_TO_ID = {
    LEGACY_ESERCIZIO_CHIEDI: "esercizio",
    OLD_ESERCIZIO_CHIEDI: "esercizio",
    OLD_CASO_CHIEDI: "caso-clinico",
    OLD_QUERY_SQL_CHIEDI: "query-sql",
    OLD_CODICE_CHIEDI: "codice",
    OLD_TIMELINE_CHIEDI: "timeline-di-eventi",
    OLD_CLASSIFICAZIONE_CHIEDI: "classificazione",
    OLD_DIMOSTRAZIONE_CHIEDI: "dimostrazione",
}

_OLD_CERCA_TO_ID = {
    OLD_CASO_CERCA: "caso-clinico",
    OLD_ESERCIZIO_CERCA: "esercizio",
}

_OUTPUT_JSON_MARKER = "OUTPUT JSON RICHIESTO"
_OUTPUT_JSON_END = "Scrivi in italiano accademico."


def _templates_by_id():
    templates = json.loads((Path(__file__).parent / 'question_type_templates.json').read_text(encoding='utf-8'))
    return {t['id']: t for t in templates}


def current_esercizio_chiedi():
    return _templates_by_id()['esercizio']['chiedi']


def _strip_output_json_block(text: str) -> str:
    idx = text.find(_OUTPUT_JSON_MARKER)
    if idx == -1:
        return text
    head = text[:idx].rstrip()
    end_idx = text.find(_OUTPUT_JSON_END, idx)
    tail = text[end_idx + len(_OUTPUT_JSON_END):].lstrip() if end_idx != -1 else ""
    if head and tail:
        return f"{head}\n\n{tail}"
    return head or tail


def migrate_custom_types(path, data):
    """Migra una sola volta i tipi salvati in recall.custom_types (prompt, cerca e varianti)."""
    if not isinstance(data, dict):
        return data
    migrations = data.get('_migrations')
    if isinstance(migrations, dict) and migrations.get('custom_types_v2'):
        return data
    recall = data.get('recall')
    if not isinstance(recall, dict):
        return data
    custom_types = recall.get('custom_types')
    if not isinstance(custom_types, list):
        return data

    by_id = _templates_by_id()
    updated = False
    for item in custom_types:
        if not isinstance(item, dict):
            continue
        chiedi = item.get('chiedi')
        if isinstance(chiedi, str):
            target_id = _OLD_CHIEDI_TO_ID.get(chiedi)
            if target_id and target_id in by_id:
                new_chiedi = by_id[target_id]['chiedi']
                if new_chiedi != chiedi:
                    item['chiedi'] = new_chiedi
                    updated = True
            else:
                stripped = _strip_output_json_block(chiedi)
                if stripped != chiedi:
                    item['chiedi'] = stripped
                    updated = True
        cerca = item.get('cerca')
        if isinstance(cerca, str):
            target_id = _OLD_CERCA_TO_ID.get(cerca)
            if target_id and target_id in by_id:
                new_cerca = by_id[target_id]['cerca']
                if new_cerca != cerca:
                    item['cerca'] = new_cerca
                    updated = True
        varianti = item.get('varianti')
        if isinstance(varianti, bool):
            if varianti:
                if item.get('id') == 'caso-clinico':
                    item['varianti'] = 'subito'
                    item['varianti_numero'] = 3
                else:
                    item['varianti'] = 'dopo'
                    item.setdefault('varianti_numero', 1)
            else:
                item['varianti'] = 'no'
                item.setdefault('varianti_numero', 1)
            updated = True

    if updated:
        data.setdefault('_migrations', {})['custom_types_v2'] = True
        if path:
            from rt.services.config_service import write_yaml_atomic
            write_yaml_atomic(path, data)
    return data


def migrate_exercise_prompt(path, data):
    """Compatibilità con il nome precedente: delega a migrate_custom_types."""
    return migrate_custom_types(path, data)


def migrate_bank(data):
    """Come l'eliminazione dal pool: toglie domande, risposte e strutture obsolete."""
    result = copy.deepcopy(data)
    questions = result.get('questions') or []
    # Solo le banche con domande o strutture dei vecchi tipi fissi: il tipo Esercizio del registro
    # usa le stesse chiavi dei tentativi e non va ripulito a ogni lettura.
    if not any(q.get('type') in LEGACY_TYPES for q in questions) and \
            not any(t.get('kind') in LEGACY_TYPES for t in result.get('templates') or []):
        return result
    deleted = {q.get('id') for q in questions if q.get('type') in LEGACY_TYPES}
    result['questions'] = [q for q in questions if q.get('id') not in deleted]
    result['answers'] = [a for a in result.get('answers', []) if a.get('question_id') not in deleted]
    result['templates'] = [t for t in result.get('templates', []) if t.get('kind') not in LEGACY_TYPES]
    result['generation_attempts'] = {k: v for k, v in result.get('generation_attempts', {}).items()
                                     if k.split(':')[0] not in LEGACY_TYPES}
    numbers = [int(q['id'][7:]) for q in questions if str(q.get('id', '')).startswith('recall_')
               and str(q['id'][7:]).isdigit()]
    result['last_question_number'] = max([result.get('last_question_number', 0), *numbers])
    return result


def legacy_labels(data):
    return isinstance(data, dict) and any(isinstance(row, dict) and
        any(k in row or 'override_' + k in row for k in LEGACY_TYPES) for row in data.values())


def migrate_registry(path, data):
    """Prima lettura della configurazione: registro e file delle lezioni locali."""
    if not isinstance(data.get('telegram') or {}, dict) or not isinstance(data.get('recall') or {}, dict):
        return data
    if 'custom_types' in (data.get('recall') or {}):
        return data
    from rt.services.config_service import write_yaml_atomic
    original = copy.deepcopy(data)
    found = {k: set() for k in LEGACY_TYPES}
    root = (data.get('telegram') or {}).get('lessons_root')
    if root and Path(root).is_dir():
        for lesson in sorted(Path(root).iterdir()):
            if not lesson.is_dir():
                continue
            try:
                _migrate_lesson(lesson, found)
            except (OSError, ValueError, yaml.YAMLError):
                continue  # una lezione illeggibile non blocca le altre
    if original.get('recall') is None:
        original['recall'] = {}
    original['recall']['custom_types'] = seeded_types(found)
    write_yaml_atomic(path, original)
    return original


def _migrate_lesson(lesson, found):
    """Una lezione: materie con i vecchi tipi trovati, etichette e banca ripulite."""
    from rt.services.config_service import write_text_atomic
    info_path = lesson / 'info.yaml'
    info = yaml.safe_load(info_path.read_text()) if info_path.is_file() else {}
    subject = str((info or {}).get('materia') or '').strip()
    for state in (lesson, lesson / '_state'):
        labels_path = state / 'section_labels.json'
        if labels_path.is_file():
            labels = json.loads(labels_path.read_text())
            if legacy_labels(labels):
                for kind, positive in POSITIVE.items():
                    if subject and any((r.get('override_' + kind) or r.get(kind)) in positive
                                       for r in labels.values() if isinstance(r, dict)):
                        found[kind].add(subject)
                write_text_atomic(labels_path, '{}\n')
        bank_path = state / 'recall_questions.json'
        if bank_path.is_file():
            bank = json.loads(bank_path.read_text())
            migrated = migrate_bank(bank)
            if migrated != bank:
                write_text_atomic(bank_path, json.dumps(migrated, ensure_ascii=False, indent=2) + '\n')


def seeded_types(found):
    templates = json.loads((Path(__file__).parent / 'question_type_templates.json').read_text())
    registry = []
    for kind, identifier in LEGACY_TYPES.items():
        if not found[kind]:
            continue
        item = copy.deepcopy(next(t for t in templates if t['id'] == identifier))
        item.pop('originali', None)
        item['materie'] = sorted(found[kind])
        registry.append(item)
    return registry
