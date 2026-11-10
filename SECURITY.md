# Security Policy

## Supported versions

The project is pre-alpha; no released version currently receives security support. Once releases exist, this file will list supported versions.

## Reporting a vulnerability

Do **not** report vulnerabilities in public Issues.

Send a private report to the repository maintainers (or the security contact configured in the GitHub repository settings) with:

- affected version/commit,
- reproduction steps or proof of concept,
- impact and affected components,
- any suggested mitigation.

Do not include real credentials, customer data, or third-party confidential material.

## Security model and non-goals

- The first version is **not a security sandbox**. Windows ACL enforcement is `partial`; UI and docs must state this.
- The model can propose commands and file edits; execution goes through Proposal + approval + a restricted executor. Approval is fail-closed and times out to rejection.
- Third-party MCP servers and Extensions are outside the trusted core. Do not load untrusted Extensions into the Host process.
- Secret material is stored in the OS credential store; logs and exported events use hashes or external encrypted references.
