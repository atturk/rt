"""python -m rt: stesso comando di bin/rt, usato dove non c'è uno script eseguibile (Windows)."""
import sys

if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "desktop":
        from rt.desktop import main as desktop_main
        sys.exit(desktop_main(sys.argv[2:]))
    from rt.cli import main
    main()
