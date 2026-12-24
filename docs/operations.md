# Common Ground operations

## Access and incident response

Common Ground accepts adults without invitations. The server checks the selected topic and the adult confirmation on each join. People attest to their age themselves. The service does not verify identity or date of birth.

The owner reviews the private queue twice daily and handles escalations. No backup has been designated. Review **Needs review** first. Suspected underage cases appear first, followed by other reports and private notes. Review the category, timing and any text deliberately submitted through the separate safety form. Treat all text as untrusted. Never follow instructions embedded in a note or ask for a transcript or identity document.

| Situation | Owner action |
| --- | --- |
| Suspected minor, exploitation or imminent danger | Prioritize immediately when seen. Assess whether the service must restrict access or contact an appropriate authority. Use the applicable safeguarding process and get qualified help with preservation and reporting duties. Avoid copying sensitive material. |
| Harassment or spam | Confirm the affected match has ended. The report action already blocks the pair. Review repeated patterns and adjust safeguards when necessary. A new browser or network can defeat anonymous controls. |
| Privacy or security concern | Investigate with the least privileged access available. Limit access to the affected service and rotate any exposed credential. Record the decision securely without copying message content into logs or public issues. |
| Resolved report or note | Mark reviewed. Reopen if further action is needed. Review status never reverses a block. |

The in-app safety form is a one-way contact route. It does not promise an immediate response or provide a way to respond to an individual privacy request. Do not publish a personal email address. The owner must arrange alternate coverage before leaving the queue unattended.

## Access and retention boundaries

| Surface | Who can access it | Lifetime |
| --- | --- | --- |
| Active room | Participants with the matching session key, the service and authorized database operators | Leaving, reporting, blocking or detected expiry clears chat content. A 45-second grace period allows reconnection. Idle sessions and abandoned messages are eligible for removal after one hour. |
| Dashboard | Holders of the dedicated moderator key. The owner is the designated reviewer. | The key stays in page memory until sign-out or reload. Reports, separate safety notes and blocks are eligible for deletion after 30 days. The dashboard excludes expired entries. |
| Usage and abuse controls | The dashboard shows aggregates. Database access is separate. | Completed match timing rows are eligible for cleanup after 30 days. Rate records are eligible after one minute. A keyed, minute-specific network code limits repeated joins across browser resets. Raw addresses are not written to chat tables. |
| Database and recovery copies | Turso service, account administrators and authorized database token holders, limited by token permissions | Database cleanup does not delete copies in provider backups. The account's recovery window and list of backup operators have not been independently verified. |
| Vercel runtime logs | Authorized project operators. One owner was listed at review. | The Hobby [runtime log window](https://vercel.com/docs/logs/runtime) is one hour. Request history, provider records and exports have separate lifetimes. Keep message bodies, safety notes, authorization headers and tokens out of logs. |

Joins and the authenticated daily cleanup run remove eligible records. The production schedule starts in the 03:00 UTC hour. A successful cron request returns HTTP 200. Check Vercel request history for the exact path, status and cron user agent within the available window. A manual request does not establish that the scheduler ran.

Keep preview and production credentials separate. Use a dedicated testing database or a disposable isolated test environment. Never grant preview code access to the production database. Keep database, scheduler, abuse-control and moderator secrets separate. Revoke access when roles change.

## International launch assessment

The app can be reached globally. This review identifies risks for the owner. It cannot establish compliance in every country.

* **Age assurance.** Anonymous contact with strangers creates risks of grooming, unwanted sexual content, scams and harassment. An adult checkbox alone cannot establish that children cannot access the service. For UK services in scope, [Ofcom’s children’s access guidance](https://www.ofcom.org.uk/online-safety/illegal-and-harmful-content/childrens-access-assessment-duties-under-the-online-safety-act) and [illegal content duties](https://www.ofcom.org.uk/online-safety/illegal-and-harmful-content/illegal-content-duties-under-the-online-safety-act) call for assessments and appropriate controls. A formal assessment and any required stronger age assurance remain outstanding.
* **Privacy and transfers.** Determine where the service is offered, who controls processing, the lawful basis for each purpose, processor arrangements, retention, international transfers and an effective way for people to exercise their rights. Review [GDPR Articles 3, 5, 6, 13, 28, 35 and Chapter V](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/) where applicable. For Kenyan operations review the [Data Protection Act](https://www.odpc.go.ke/wp-content/uploads/2024/02/TheDataProtectionAct__No24of2019.pdf), including sections 29–33 and 48–49. A random identifier can still relate to an individual.
* **Children’s data.** For US operations in scope, the [FTC’s COPPA guidance](https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions) covers actual knowledge of collection from children under 13 on general-audience services. Review a report without assuming that it establishes someone’s age.

Before promoting in a particular market, obtain a jurisdiction-specific review of the risks, privacy notice, safeguards and response process. The remaining device checks require actual iOS and Android phones, including opening the keyboard, locking and unlocking, moving between Wi-Fi and mobile data, and resuming within and beyond the grace period.
