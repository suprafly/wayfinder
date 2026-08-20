# Use discovered Sextant configuration during ADR validation

ADR authoring now passes the already-discovered Sextant configuration path to post-authoring `check` and `audit` commands. This supports repositories such as Tiger Radio whose architecture configuration is stored at `config/architecture.yml` rather than the repository root.
