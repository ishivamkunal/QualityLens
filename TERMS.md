# Terms for the commercial build — draft for legal review

This document is a starting point, not legal advice. Have counsel review it
before shipping a paid product. The project's source code is MIT-licensed; if
these terms ever conflict with the MIT licence for that source, the MIT
licence governs the source. A paid binary or subscription can carry separate
terms.

## Licence grant

A purchased licence gives one named user or one organisation the right to run
QualityLens on the number of machines stated on the invoice. Redistribution of
the installer is not permitted unless the licence says so.

## What the product does

QualityLens runs automated checks against websites you choose and produces
local reports and evidence files. It does not certify a website, replace a
manual accessibility audit, or guarantee that a site is secure, compliant or
free of defects.

## Your responsibilities

- Scan only sites and systems you own or are authorised to test.
- Supply credentials only for hosts you are allowed to access.
- Review findings before acting on them. Automated accessibility checks cover
  a subset of WCAG; automated visual and link checks can produce false
  positives and false negatives.
- Keep your evidence folder and any evidence-signing key protected.

## Acceptable use

Do not use the tool for bot-detection evasion, unauthorised scanning, or to
publish misleading compliance claims. The tool deliberately does not bypass
WAFs or CAPTCHAs; a blocked page is reported as not tested.

## Evidence and liability

Reports and SHA-256/HMAC seals are technical evidence of what the tool
observed on your machine at a point in time. They are not legal proof and are
provided without warranty. To the extent permitted by law, the software is
provided "as is" and the vendor is not liable for decisions made solely from
automated results.

## Third-party components

BackstopJS (vendored fork), Playwright/Chromium, Lighthouse, axe-core and the
other dependencies keep their own licences. See `THIRD_PARTY_NOTICES.md` and
the SBOMs in `sbom/`.

## Support, updates and refunds

Define support response times, the update window, and the refund policy in the
order form before sale. This draft intentionally does not invent them.
