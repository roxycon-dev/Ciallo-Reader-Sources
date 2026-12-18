# V3 developer preview

Revision 202 is consumed only by the explicitly enabled development runtime,
separate from the archive of all 38 sources and the stable update channel.
The 38 existing IDs and kinds are retained; the only changed built-in behavior
is the publicly accessible Sudugu search parameter. The new entry is
`repo_peppercarrot`. This preview is not a migration or reachability claim
for all existing sources.

## Authoring and independent network review

Contributors edit `authoring/sources.json`; it contains declarative rules only.
Maintainers independently review scope and rights in `review/approvals.json`.
No author keys, credentials, signatures or site sessions are needed.
Application access is anonymous HTTPS to reviewed path prefixes, without URL
queries, credential injection or redirects in this preview.

    python -B runtime-v3/authoring_guard.py --baseline catalog/source.json       --sources runtime-v3/authoring/sources.json       --approvals runtime-v3/review/approvals.json

The hash must equal the exact delivered bytes in `runtime-v3/catalog.json`.
Use a higher revision to install a prior **accepted** rule set; keep delivered IDs.
To withdraw an origin, remove its approval and change its source to a bare
paused or retired identity before publishing a higher revision. The App won't
reuse an older cached approval after any scope change. Do not publish an
intentionally invalid test control or make it a recovery candidate.

## Pepper&Carrot attribution

Pepper&Carrot, by David Revoy and contributors. [Official license and project
philosophy](https://www.peppercarrot.com/en/philosophy/index.html), CC BY 4.0
([license](https://creativecommons.org/licenses/by/4.0/)).
Application data links to the authorized publisher's [episode
index](https://www.peppercarrot.com/en/webcomics/peppercarrot.html), in its published
order. The "Publisher updates" and "All episodes" entries do not claim to be a
popularity ranking. No comics files are copied into this source repository.
