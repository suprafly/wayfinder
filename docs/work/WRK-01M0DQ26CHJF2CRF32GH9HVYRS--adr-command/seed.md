# First-class Wayfinder /adr command

Implement a provider-neutral Wayfinder `/adr` workflow that performs governed architectural due diligence, fronts relevant Sextant and existing ADR context, produces a bounded ADR proposal, stops for explicit human approval, and persists only an approved proposal through canonical BRFX ADR machinery. Existing ADRs must remain unchanged; no local model dogfood is part of this implementation.
