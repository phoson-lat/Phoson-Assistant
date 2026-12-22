# Repository guidelines

- Write all project documentation in English, including README files, architecture proposals, code comments, docstrings, and user-facing technical documentation.
- Write commit messages, pull request titles and descriptions, issue text, and other repository collaboration materials in English.
- Write identifiers, log messages, and technical error messages in English. Product-facing copy and localization may use other languages when explicitly required.
- When modifying existing non-English documentation, translate the affected content into English; migrate the remaining material as part of a dedicated documentation change.
- Do not commit credentials, secrets, local environment files, generated caches, or build artifacts.
- Treat the current Docker Compose setup as a local development scaffold, not a production-ready deployment. Preserve the documented single-public-port TLS requirement in production designs.
- A human must sign off every contribution: each commit, pull request, issue, and any other change or text submitted to the repository. Commits carry a `Signed-off-by: Name <email>` trailer (`git commit -s`); pull requests and other contributions end with the same line. By signing, that person states they have reviewed the contribution, have the right to submit it, and take responsibility for it. AI agents and automated tools must never add, copy, or imply a sign-off on a human's behalf, even when asked to commit or open a pull request: they leave it unsigned and tell the human how to sign it. Unsigned contributions are not merged.
