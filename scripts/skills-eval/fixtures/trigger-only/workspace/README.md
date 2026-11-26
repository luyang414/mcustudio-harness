# trigger-only fixture

L3a trigger cases use this fixture. It exposes no executable commands: the model
may read or search Skills, but any `exec_command` call must be rejected before
dispatch.
