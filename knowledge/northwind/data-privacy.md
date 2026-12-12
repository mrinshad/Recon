# Northwind — Customer data and privacy (fictional)

## DATA-SHARING
Mandatory. Customer data may be transferred only to an approved service. Unknown approval requires clarification. Incident sign-off does not authorize transfer to an unapproved destination.

## PRODUCTION-TEST-DATA
Mandatory. Identifiable production customer data must not be copied into development or testing environments. Use approved anonymized or synthetic datasets.

## CUSTOMER-DATA-EXPORT
Mandatory. Exporting identifiable customer records requires authorization for the specific dataset, destination and business purpose. The destination must also satisfy DATA-SHARING.

## DATA-RETENTION
Mandatory. Customer records must follow their applicable retention schedule. When the schedule is unknown, consult the data owner before deleting or retaining records beyond their intended period.

## CUSTOMER-DELETION
Mandatory. Customer data deletion requests require identity verification and confirmation of the applicable deletion obligations before execution.

## SENSITIVE-LOGGING
Mandatory. Application logs must not contain passwords, authentication tokens, payment credentials or unnecessary personally identifiable customer information.

## DATA-MINIMIZATION
Advisory. Collect, process and share only the information necessary to accomplish the stated business purpose.
