import os

app = defines.get("app")
app_name = os.path.basename(app) if app else "RT.app"

# dmgbuild esegue questo file con exec(): __file__ non esiste, la cartella arriva da build_app.py.
here = defines["dir"]
HELP = "Se RT non si apre.txt"

files = ([app] if app else []) + [os.path.join(here, HELP)]
symlinks = {"Applications": "/Applications"}

background = os.path.join(here, "background.png")
icon = os.path.join(os.path.dirname(here), "icons", "rt.icns")

window_rect = ((200, 120), (660, 520))
icon_size = 112

icon_locations = {
    app_name: (160, 140),
    "Applications": (500, 140),
    HELP: (330, 420),
}

# build_app.py crea prima un .dmg scrivibile per nascondere i file di servizio, poi lo comprime.
format = defines.get("format", "UDZO")
volume_name = "RT"
show_status_bar = False
show_toolbar = False
show_sidebar = False
