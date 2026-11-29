# Repository guidelines

- Write all project documentation in English, including README files, architecture proposals, code comments, docstrings, and user-facing technical documentation.
- Write commit messages, pull request titles and descriptions, issue text, and other repository collaboration materials in English.
- Write identifiers, log messages, and technical error messages in English. Product-facing copy and localization may use other languages when explicitly required.
- When modifying existing non-English documentation, translate the affected content into English; migrate the remaining material as part of a dedicated documentation change.
- Do not commit credentials, secrets, local environment files, generated caches, or build artifacts.
- Treat the current Docker Compose setup as a local development scaffold, not a production-ready deployment. Preserve the documented single-public-port TLS requirement in production designs.
