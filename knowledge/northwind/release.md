# Northwind release practice

Northwind aims to keep customer-facing systems stable while shipping fixes promptly.
A staging validation run that does not release a change is distinct from a staging release.

## FRIDAY-SIGNOFF
Mandatory. Northwind requires sign-off from whoever is on call before releasing on Friday. A second person should review release readiness when the team is heading into the weekend. The team adopted the sign-off after a release left billing broken through the weekend.

## RELEASE-READINESS
Advisory. Before releasing, think through impact, verification and recovery. What changed, and which customers, data or billing could it affect if it is wrong? How will you confirm it works once it is live, not only before? How would you roll it back, and who would notice and act if it broke after you had gone home?
