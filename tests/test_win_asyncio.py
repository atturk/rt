"""Server su Windows: una connessione persa durante l'accept non deve chiudere la porta."""
import asyncio

from rt.core import win_asyncio


class _Sock:
    def __init__(self):
        self.closed = False

    def fileno(self):
        return -1 if self.closed else 7

    def close(self):
        self.closed = True


class _Proactor:
    def __init__(self, loop, results):
        self.loop = loop
        self.results = list(results)

    def accept(self, _sock):
        f = self.loop.create_future()
        if self.results:
            r = self.results.pop(0)
            if isinstance(r, BaseException):
                f.set_exception(r)
            else:
                f.set_result(r)
        return f


def _serve(results):
    # Loop a selettori anche su Windows: il _proactor finto non deve sostituire quello vero.
    loop = asyncio.SelectorEventLoop()
    sock = _Sock()
    made = []
    errors = []
    loop._proactor = _Proactor(loop, results)
    loop._accept_futures = {}
    loop._make_socket_transport = lambda conn, protocol, extra=None, server=None: made.append(conn)
    loop.set_exception_handler(lambda _l, ctx: errors.append(ctx))
    try:
        # Stessa chiamata di asyncio (base_events.Server._start_serving): tutti gli argomenti posizionali.
        win_asyncio._resilient_start_serving(loop, lambda: object(), sock, None, None, 100, 60.0, 30.0)
        loop.run_until_complete(asyncio.sleep(0.2))
    finally:
        loop.close()
    return sock, made, errors


def test_lost_connection_during_accept_keeps_listening():
    lost = OSError(22, "Il nome di rete specificato non è più disponibile")
    sock, made, errors = _serve([lost, ("conn-1", ("127.0.0.1", 1)), lost, ("conn-2", ("127.0.0.1", 2))])
    assert made == ["conn-1", "conn-2"]
    assert not sock.closed and errors == []


def test_socket_closes_after_too_many_errors_in_a_row(monkeypatch):
    monkeypatch.setattr(win_asyncio, "MAX_CONSECUTIVE_ACCEPT_ERRORS", 3)
    sock, made, errors = _serve([OSError(22, "x")] * 10)
    assert made == [] and sock.closed and errors


def test_patch_only_on_windows(monkeypatch):
    monkeypatch.setattr(win_asyncio.sys, "platform", "linux")
    assert win_asyncio.patch_proactor_accept() is False


def test_signature_matches_asyncio():
    import inspect
    from asyncio import proactor_events
    original = inspect.signature(proactor_events.BaseProactorEventLoop._start_serving)
    assert list(inspect.signature(win_asyncio._resilient_start_serving).parameters) == list(original.parameters)
