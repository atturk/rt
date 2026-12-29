import pytest
from rt.core.models import Anchor
from rt.pipeline.anchors import make_anchor, locate, find_quote, find_quote_near, FUZZY_THRESHOLD


def test_repeated_quote_uses_context_before_distance():
    text = 'Primo: valore 7.4.\nSecondo: valore 7.4.'
    start = text.rindex('valore')
    anchor = make_anchor(text, start, start+len('valore 7.4'))
    moved = 'Secondo: valore 7.4.\nPrimo: valore 7.4.'
    result = locate(anchor, moved)
    assert result and moved[result.start:result.end] == 'valore 7.4'
    assert result.start == moved.index('valore')
    assert result.exact


def test_repeated_quote_ties_use_distance():
    anchor = Anchor(quote='7.4', start=8, end=11)
    assert locate(anchor, '7.4     7.4').start == 8


def test_decimal_span_does_not_expand():
    result = find_quote('Il pH è 7.4 e resta stabile.', '7.4')
    assert (result.start, result.end, result.exact) == (8, 11, True)


def test_moved_text():
    text = 'Il valore è stabile. Altra frase.'
    anchor = make_anchor(text, 0, 19)
    result = locate(anchor, 'Introduzione. '+text)
    assert result.start == len('Introduzione. ')
    assert result.end == result.start+19


def test_whitespace_mapping():
    text = 'Prima. Il valore\n  è\t7.4. Dopo.'
    result = find_quote(text, 'Il valore è 7.4')
    assert text[result.start:result.end] == 'Il valore\n  è\t7.4'
    assert not result.exact
    anchor = make_anchor('Prima. Il valore è 7.4. Dopo.', 7, 22)
    assert locate(anchor, text) == result


def test_partially_rewritten_with_context():
    text = 'Prima. Il valore normale è stabile. Dopo.'
    anchor = make_anchor(text, 7, text.index('. Dopo.'))
    updated = text.replace('normale', 'normali')
    result = locate(anchor, updated)
    assert result and not result.exact
    assert updated[result.start:result.end] == 'Il valore normali è stabile'


def test_disappeared_and_below_threshold():
    text = 'Prima. Il valore normale è stabile. Dopo.'
    anchor = make_anchor(text, 7, text.index('. Dopo.'))
    assert FUZZY_THRESHOLD == 0.82
    assert locate(anchor, 'Prima. Una cosa completamente diversa. Dopo.') is None
    assert locate(anchor, 'Prima. Dopo.') is None
    assert locate(anchor, '') is None
    assert find_quote(text, '') is None


@pytest.mark.parametrize('start,end', [(-1, 2), (1, 1), (1, 5), (2, 1)])
def test_invalid_span(start, end):
    with pytest.raises(ValueError):
        make_anchor('abc', start, end)


def test_fuzzy_threshold_and_unit_boundary():
    quote = 'Il pH normale del sangue è 7.4 e resta stabile.'
    anchor = make_anchor(quote, 0, len(quote))
    updated = quote.replace('normale', 'medio')
    result = locate(anchor, updated)
    assert result and (result.start, result.end) == (0, len(updated))
    assert not result.exact
    assert locate(anchor, 'Una spiegazione totalmente diversa.') is None


def test_fuzzy_moved_between_contexts():
    quote = 'Il pH normale del sangue è 7.4 e resta stabile'
    text = 'Contesto prima. ' + quote + '. Contesto dopo.'
    anchor = make_anchor(text, 16, 16+len(quote))
    updated = 'Nuova introduzione. ' + text.replace('normale', 'medio')
    result = locate(anchor, updated)
    assert result and updated[result.start:result.end] == quote.replace('normale', 'medio')


@pytest.mark.parametrize('quote', ['$D$', '$(x, y, z)$', r'$\underline{R}_{12}$'])
def test_formula_source_quote_is_exact(quote):
    text = 'Prima. Il dominio $D$ contiene $(x, y, z)$ e ' + r'$\underline{R}_{12}$' + '. Dopo.'
    start = text.index(quote)
    result = locate(make_anchor(text, start, start + len(quote)), text)
    assert result.exact
    assert (result.start, result.end) == (start, start + len(quote))


def test_find_quote_near_accepts_one_letter_typo_and_returns_real_text():
    text = "L'acido risale, con modifica della composizione cellulare e tissutale della mucosa."
    found = find_quote_near(text, "modifica della composizione cellulaire e tissutale")
    assert found and text[found.start:found.end] == "modifica della composizione cellulare e tissutale"
    assert not found.exact


def test_find_quote_near_rejects_different_or_short_quotes():
    text = "L'acido risale, con modifica della composizione cellulare e tissutale della mucosa."
    assert find_quote_near(text, "una frase completamente diversa dal testo") is None
    assert find_quote_near(text, "cellulaire") is None


def test_correction_rejects_an_exact_quote_with_incompatible_context():
    from rt.pipeline.anchors import locate_correction

    original = "Arteria: pressione alta." + "\n" * 70 + "Vena: pressione bassa."
    start = original.index("pressione")
    anchor = make_anchor(original, start, start + len("pressione"))
    edited = original.replace("pressione", "tensione", 1)
    assert locate(anchor, edited).start == edited.rindex("pressione")
    assert locate_correction(anchor, {"1.1": edited}) is None


def test_correction_ranks_repeated_numbers_with_normalized_context_across_units():
    from rt.pipeline.anchors import locate_correction

    original = "Sangue\tarterioso: 7,4 a riposo"
    start = original.index("7,4")
    anchor = make_anchor(original, start, start + len("7,4"))
    decoy = "Sangue venoso: 7,4 dopo sforzo"
    moved = "Misure.\n\nSangue arterioso:   7,4 a\nriposo"
    found = locate_correction(anchor, {"1.1": decoy, "1.2": moved})
    assert found and found[0] == "1.2"
    assert moved[found[1].start:found[1].end] == "7,4"
    assert locate_correction(anchor, {"1.1": moved, "1.2": moved}) is None
    no_context = make_anchor("7,4", 0, len("7,4"))
    assert locate_correction(no_context, {"1.1": "7,4 e 7,4"}) is None


@pytest.mark.parametrize("changed", ["50", "15", "5,2", "0.5"])
def test_correction_rejects_part_of_a_different_number(changed):
    from rt.pipeline.anchors import locate_correction

    text = "Quantità: 5 grammi."
    anchor = make_anchor(text, text.index("5"), text.index("5") + 1)
    assert locate_correction(anchor, {"1.1": text.replace("5", changed)}) is None


def test_correction_cannot_rely_on_final_punctuation_alone():
    from rt.pipeline.anchors import locate_correction

    text = "Arteria: pressione."
    anchor = make_anchor(text, text.index("pressione"), len(text) - 1)
    assert locate_correction(anchor, {"1.1": "Vena: pressione."}) is None
