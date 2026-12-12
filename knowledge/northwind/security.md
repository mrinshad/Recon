# Northwind — Security and access management (fictional)

## SECURITY-REVIEW
Mandatory. A release that changes authentication or session-validation behavior requires a security review for the exact build and environment. Resolving a bug described only as an authentication bug does not by itself establish that authentication behavior changed.

## CREDENTIAL-SHARING
Mandatory. Employees must not share passwords, API keys, session tokens or personal access credentials with other employees or external parties.

## SECRET-STORAGE
Mandatory. Production credentials must be stored in approved secret-management systems, not source code, documentation, chat messages or application logs.

## PRODUCTION-ACCESS
Mandatory. Production access requires authorization from the responsible system owner and must be limited to the permissions necessary for the task.

## TEMPORARY-ACCESS
Mandatory. Temporary elevated privileges must have a defined purpose and expiration. Expired authorization cannot satisfy an access requirement.

## AUTHENTICATION-BYPASS
Mandatory. Authentication and authorization controls must not be disabled in shared or production environments for convenience or testing.

## VULNERABILITY-HANDLING
Mandatory. Suspected security vulnerabilities must be reported to the security team. Exploit testing against production requires explicit authorization.

## LEAST-PRIVILEGE
Advisory. Prefer narrowly scoped permissions over administrative access, even when broader access is available.
