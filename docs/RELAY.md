# Relay para runners

HardFire expone, en su servidor local (`127.0.0.1:<HARDFIRE_MCP_PORT>`, 8765 por defecto), endpoints para que un runner local use la red y las cookies de una pestaña de juego aislada. Solo aceptan clientes locales sin cabecera `Origin`.

| Endpoint | Qué hace |
|---|---|
| `POST /relay` | Una request HTTP con la sesión de la pestaña (`net.request`, redirecciones devueltas sin seguir, cookies sembradas con `set_cookies` o `Cookie`). |
| `POST /relay/ws/open`, `/send`, `/recv`, `/close` | El WebSocket real de Chromium dentro de la pestaña; `recv` no pierde frames si un poll se corta. |
| `POST /relay/capture` | Abre una URL en la pestaña y devuelve la primera request del cliente oficial que coincida, con su respuesta (para sesiones que arma el navegador). |

Los runners Rust (`Shisetsu-Code/Runner-final`, rama `consolidado/codigo-vivo-20261209`) lo usan con `RUNNER_HARDFIRE=http://127.0.0.1:<puerto>`.

Tests: `npm test`. Al 2026-12-09 fallan 7 que no tocan el relay: 5 del plugin empaquetado y 2 del fuzzer de Nolimit.
