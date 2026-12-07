# ADR 0002 — Modular monolith and template lifecycle

Accepted: one API process, hexagonal modules, explicit ports and adapters; no distributed architecture by default. Forge and generated apps are separate repositories. Copier records template origin/version and answers; future upgrade support is deferred. Shared contracts describe transport only. This avoids coupling domain to HTTP or database frameworks.
