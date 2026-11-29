/*
 * packaging/macos/launcher.c
 * Eseguibile principale di RT.app (Contents/MacOS/RT), compilato per arm64 da scripts/build_app.py.
 *
 * Deve essere un binario Mach-O nativo: se CFBundleExecutable è uno script di shell, sui Mac
 * Apple Silicon senza Rosetta macOS chiede di installare Rosetta prima di aprire l'app.
 *
 * Fa quello che faceva il vecchio script: va nella home, disattiva i .pyc e passa a
 *   Resources/app/python/bin/python3 Resources/app/bin/rt desktop [argomenti...]
 */
#include <errno.h>
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    char exe[PATH_MAX], real[PATH_MAX], dir[PATH_MAX];
    char app[PATH_MAX], python[PATH_MAX], script[PATH_MAX];
    uint32_t size = sizeof(exe);
    if (_NSGetExecutablePath(exe, &size) != 0 || realpath(exe, real) == NULL) {
        fprintf(stderr, "RT: percorso dell'app non trovato\n");
        return 1;
    }
    strncpy(dir, dirname(real), sizeof(dir) - 1);
    dir[sizeof(dir) - 1] = '\0';
    /* dir = RT.app/Contents/MacOS */
    if (snprintf(app, sizeof(app), "%s/../Resources/app", dir) >= (int)sizeof(app)
        || realpath(app, real) == NULL) {
        fprintf(stderr, "RT: cartella Resources/app mancante\n");
        return 1;
    }
    snprintf(python, sizeof(python), "%s/python/bin/python3", real);
    snprintf(script, sizeof(script), "%s/bin/rt", real);

    const char *home = getenv("HOME");
    if (home == NULL || chdir(home) != 0) {
        fprintf(stderr, "RT: home non accessibile\n");
        return 1;
    }
    setenv("PYTHONDONTWRITEBYTECODE", "1", 1);

    char **args = calloc((size_t)argc + 4, sizeof(char *));
    if (args == NULL) return 1;
    int n = 0;
    args[n++] = python;
    args[n++] = script;
    args[n++] = "desktop";
    for (int i = 1; i < argc; i++) args[n++] = argv[i];
    args[n] = NULL;
    execv(python, args);
    fprintf(stderr, "RT: impossibile avviare %s: %s\n", python, strerror(errno));
    return 1;
}
