# Code review

This is ArcSite's fork of Documenso. ArcSite customers and their homeowners sign
proposals on it, and cloudservice drives it through API v1. Review what the PR
changes on top of upstream. [ARCSITE_CUSTOMIZATIONS.md](ARCSITE_CUSTOMIZATIONS.md)
lists every ArcSite change and the calls cloudservice makes; `AGENTS.md` holds
upstream's conventions.

## What failure looks like here

| Surface | Check the contract that can break |
| --- | --- |
| A signer gets stuck | Signers use old phones, slow networks and pages kept open for days, and they return to links already used. Follow a repeated tap, a stale page, an already completed document and a failed request. An error the page cannot recover from loses the signature. |
| What the signed document says | A value the signer sees is the value stored and sealed into the PDF, in the right field, with the right date and time zone. A signature entered for one field is not reused elsewhere before the server has saved it. |
| cloudservice integration | The calls, fields, statuses, webhook payload and signing link in the customization table stay as they are. Stored signing links never expire, `redirectUrl` still wins in its documented order, and the sales link still opens inside an iframe. |
| Loading the signing page | Production serves assets from a CDN with a second build as the fallback. Check asset paths, the startup timer, the nonce, and variables that must be listed in `turbo.json`. |
| Upstream merges | Each entry in ARCSITE_CUSTOMIZATIONS.md must survive the merge, and `ArcSite:` comments mark the code. A changed default upstream can break cloudservice without a conflict. |
| Database | Migrations run by hand against the production database. Keep the names of migrations production has already applied. |

## Risk tiers

The automatic review (`.github/workflows/claude-review.yml`) first sorts each PR
into a tier and labels high-risk ones `risk:high`. A PR is **high risk** when its
diff changes how any of these behave:

- signing, completing, rejecting or expiring a document, the order of
  recipients, and what is written to fields and the audit log;
- PDF sealing, the certificate, field insertion, dates and time zones;
- API v1, webhooks, signing links, redirects or embedding, as cloudservice and
  arcsite_web use them;
- who can open or change a document: tokens, sessions, rate limits, private
  address checks and secrets;
- whether the signing page loads: startup, asset hosting, the build and
  Content-Security-Policy;
- stored data: any migration, or a script that rewrites or deletes rows;
- an upstream merge or upgrade. When `gh pr diff` refuses because the diff is too
  large, it is one of these;
- GitHub Actions that receive credentials, and this list.

Everything else is **standard**, including styling that leaves fields usable,
translations, tests and admin pages. High-risk PRs get a deeper review, and the
author answers every finding before merging. Neither tier blocks a merge.

## Evidence and proportionality

- Review ArcSite's changes, not upstream's code. In an upstream merge, read the
  conflict resolutions, the files listed in ARCSITE_CUSTOMIZATIONS.md, new
  migrations and changed defaults. Say in the summary what was not read.
- A correctness finding needs an introduced behavior change, a reachable
  workflow, source evidence and a concrete consequence for a signer, for
  cloudservice or for the signed PDF. API v1 creates V1 envelopes, so a defect
  only in the V2 editor has little effect here.
- A change to ArcSite behavior that leaves ARCSITE_CUSTOMIZATIONS.md out of date
  is a finding: the next upstream merge relies on it.
- Prefer the smallest change to upstream files; a refactor there makes the next
  merge harder. Request tests only for plausible regressions missed by existing
  coverage. Leave formatting, lint and types to the existing checks.
- Every finding cites a path and line range at the reviewed head, plus the
  caller that makes it reachable. Tag a defect the PR did not introduce
  `[Pre-existing]` and leave it out of the count.
- At most three nits per review.

## Validation and re-review

CI builds the app and the Docker image. `E2E Tests` waits for a runner this fork
does not have and fails after 24 hours, so its result says nothing. The PR body says how signing was checked
on the test site, including a phone when the signing page changed; name what it
leaves out. The automatic review reads source and the discussion it is given
only.

On a new push, revisit earlier findings, acknowledge the fixed ones, inspect the
new diff, and do not reopen a settled finding because its line or wording
changed. Lead with the actionable finding count. Zero findings is a valid
result, not proof of production readiness.
