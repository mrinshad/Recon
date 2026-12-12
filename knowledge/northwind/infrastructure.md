# Northwind — Database and infrastructure (fictional)

## MIGRATION-BACKUP
Mandatory. A release containing a destructive database migration requires a verified backup for the exact build and environment before the migration. Treat an uncertain destructive change as needing clarification.

## DATABASE-ACCESS
Mandatory. Direct production database access requires authorization from the database owner for the intended operation.

## BULK-DATA-UPDATE
Mandatory. Bulk production data modifications require a review of the affected records and a documented recovery procedure.

## INFRASTRUCTURE-CHANGE
Mandatory. Changes to production networking, firewall rules, cloud permissions or infrastructure configuration require infrastructure team approval.

## BACKUP-RETENTION
Mandatory. Production backups must not be deleted before their retention period expires unless an authorized replacement or retention exception exists.

## DATABASE-PERFORMANCE
Advisory. Evaluate query execution plans and expected resource consumption before introducing expensive production queries.

## CAPACITY-PLANNING
Advisory. Consider expected traffic, resource consumption and recovery capacity when planning major infrastructure changes.
