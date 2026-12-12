# Northwind — Engineering and release management (fictional)

## RELEASE-TESTING
Mandatory. Releases require successful completion of the applicable automated tests for the exact build. Failed or unverified tests must be addressed before proceeding.

## CODE-REVIEW
Mandatory. Changes to protected branches require approval from at least one reviewer other than the author.

## BILLING-REVIEW
Mandatory. Changes affecting payment processing, subscriptions, invoicing or financial calculations require approval from the billing team.

## PRODUCTION-CONFIG
Mandatory. Production configuration changes require review by the responsible service owner. Emergency status does not automatically waive this requirement.

## DEPENDENCY-REVIEW
Mandatory. New third-party dependencies require license and security review before being introduced into production.

## BREAKING-CHANGES
Mandatory. Breaking API changes require a documented migration plan and notification to affected consumers before release.

## FEATURE-FLAGS
Advisory. Prefer feature flags and gradual rollouts for changes with significant customer impact.

## TECHNICAL-DEBT
Advisory. When introducing temporary workarounds, document their limitations and create a follow-up task.

## ROLLBACK-PRACTICE
Advisory. Before rolling back, check data compatibility and identify how to verify recovery.
