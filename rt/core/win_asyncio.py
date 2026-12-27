"""
rt.core.win_asyncio
Su Windows asyncio usa il ProactorEventLoop. Se un client chiude la connessione mentre il
server la sta accettando (WinError 64 «nome di rete non più disponibile», 10054, ...), il ciclo
di accept di asyncio chiude il socket in ascolto: il processo resta vivo ma la porta non
risponde più, e la finestra resta ferma. Qui l'accept fallito su una singola connessione
viene ripreso, invece di chiudere il server. Solo dopo molti errori di fila il socket si chiude
come prima, per non girare a vuoto su un socket davvero rotto.
"""
from __future__ import annotations

import logging
import sys

log = logging.getLogger("rt.api")

MAX_CONSECUTIVE_ACCEPT_ERRORS = 50
_patched = False


def _resilient_start_serving(self, protocol_factory, sock, sslcontext=None, server=None,
                             backlog=100, ssl_handshake_timeout=None, ssl_shutdown_timeout=None):
    from asyncio import exceptions, trsock

    failures = 0

    def loop(f=None):
        nonlocal failures
        try:
            if f is not None:
                try:
                    conn, addr = f.result()
                except OSError as exc:
                    # Una sola connessione persa durante l'accept: il socket in ascolto è sano.
                    failures += 1
                    if sock.fileno() == -1 or self.is_closed() or failures > MAX_CONSECUTIVE_ACCEPT_ERRORS:
                        raise
                    log.warning("Connessione persa durante l'accept (%s): continuo ad ascoltare.", exc)
                    self.call_later(min(0.5, 0.01 * failures), loop)
                    return
                failures = 0
                protocol = protocol_factory()
                if sslcontext is not None:
                    self._make_ssl_transport(
                        conn, protocol, sslcontext, server_side=True,
                        extra={"peername": addr}, server=server,
                        ssl_handshake_timeout=ssl_handshake_timeout,
                        ssl_shutdown_timeout=ssl_shutdown_timeout)
                else:
                    self._make_socket_transport(conn, protocol, extra={"peername": addr}, server=server)
            if self.is_closed():
                return
            f = self._proactor.accept(sock)
        except OSError as exc:
            if sock.fileno() != -1:
                self.call_exception_handler({
                    "message": "Accept failed on a socket",
                    "exception": exc,
                    "socket": trsock.TransportSocket(sock),
                })
                sock.close()
        except exceptions.CancelledError:
            sock.close()
        else:
            self._accept_futures[sock.fileno()] = f
            f.add_done_callback(loop)

    self.call_soon(loop)


def patch_proactor_accept() -> bool:
    """Rende il server resistente alle connessioni perse durante l'accept (solo Windows)."""
    global _patched
    if _patched or sys.platform != "win32":
        return False
    import inspect
    from asyncio import proactor_events
    original = proactor_events.BaseProactorEventLoop._start_serving
    # Un Python con una firma diversa resta com'è: meglio il difetto noto che un server che non parte.
    if list(inspect.signature(original).parameters) != list(inspect.signature(_resilient_start_serving).parameters):
        log.warning("asyncio con firma di _start_serving diversa: accept non modificato.")
        return False
    proactor_events.BaseProactorEventLoop._start_serving = _resilient_start_serving
    _patched = True
    return True
