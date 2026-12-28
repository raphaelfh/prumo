"""A Redis that accepts, answers the greeting and PING, and then says nothing more."""

from __future__ import annotations

import socket
import threading
from collections.abc import Generator
from contextlib import contextmanager, suppress

_ANSWERS = {b"CLIENT": b"+OK\r\n", b"SELECT": b"+OK\r\n", b"PING": b"+PONG\r\n"}


class SilentBroker:
    def __init__(self) -> None:
        self._server = socket.create_server(("127.0.0.1", 0))
        self._open: list[socket.socket] = []
        self.url = f"redis://127.0.0.1:{self._server.getsockname()[1]}/0"
        #: Set once a command was left without an answer: somebody waits now.
        self.stalled = threading.Event()
        #: The commands left without an answer.
        self.unanswered: list[bytes] = []
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self) -> None:
        while True:
            try:
                client, _ = self._server.accept()
            except OSError:
                return
            self._open.append(client)
            threading.Thread(target=self._serve, args=(client,), daemon=True).start()

    def _serve(self, client: socket.socket) -> None:
        try:
            with client.makefile("rb") as stream:
                while head := stream.readline():
                    words = []
                    for _ in range(int(head[1:])):
                        size = int(stream.readline()[1:])
                        words.append(stream.read(size + 2)[:-2])
                    answer = _ANSWERS.get(words[0].upper())
                    if answer is not None:
                        client.sendall(answer)
                    else:
                        self.unanswered.append(words[0].upper())
                        self.stalled.set()
        except (OSError, ValueError):
            return

    def close(self) -> None:
        """Drop every connection: whoever still waits gets an error."""
        self._server.close()
        for client in self._open:
            with suppress(OSError):
                client.shutdown(socket.SHUT_RDWR)
            client.close()


@contextmanager
def silent_broker() -> Generator[SilentBroker, None, None]:
    broker = SilentBroker()
    try:
        yield broker
    finally:
        broker.close()
