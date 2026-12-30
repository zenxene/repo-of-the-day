# AGENTS.md

## Multi-agent shared-lock protocol (2026-12-23)

The lock file does not live in this public repository: placeholder declarations (who is currently changing which files) are stored in a private memory repository; this repository carries no internal context. This is a collaboration convention, not an operating-system-level enforced lock: an agent that does not check the lock can still overwrite files.

1. Read the lock file before starting; if a file you need to change is already claimed, stop and notify the holder — do not work around it or jump ahead.
2. If unclaimed, write your placeholder first, then change files; never the reverse order. One placeholder per line, in the format `agent: <name> | files: <files, comma-separated> | since: <time> | task: <one sentence>`; claim at file level, not whole-repository level; non-overlapping claims may proceed in parallel.
3. Update your placeholder before expanding your change scope; if a new placeholder overlapping yours appears, stop and notify.
4. After changes are complete and the commit/push is confirmed, clear only your own placeholder; never clear a lock before the work is saved/committed.
5. Prefix commit messages with the author tag `[agent:<name>]`, identifying which agent produced them.
6. If a holder is unresponsive: notify and wait first; clear its lock only after confirming it has finished or crashed, and record the reason for clearing in the handoff record in the private memory repository — never silently seize a lock.

## Replication iron rule (2026-12-23)

Mechanical replication is absolutely prohibited. Any replication or borrowing is analyzed and researched first, then adapted: the reference's structure (task and data semantics), its philosophy (aesthetic principles), and its adaptation (what transfers vs. what is form-specific); conclusions are written into the private memory repository before any work begins. Borrowed form must be supported by this site's own data semantics; state decoration without data support (unread dots, borrowed label words) is prohibited. Parameter alignment (colors/radii/sizes) does not equal practicing the philosophy; acceptance judges whether the core task got smoother.

## Full-delivery mandatory acceptance contract V2.0 (2026-12-24, supersedes the old short version)

# Full-Delivery Mandatory Acceptance Contract V2.0
## Five hard gates · depth first · evidence closed loop · no false completion claims

### 1. Highest execution principle

Delivery is not code written, not modules created, not tests passing, and not a feature that merely looks implemented.

**Delivery complete = the feature truly exists + the interface is truly wired + the user path is truly walkable + the evidence is truly verifiable + existing functionality is unbroken.**

All deliveries must be accepted against this contract.

Not accepted:
- Code existence in place of feature usability.
- Module creation in place of module wiring.
- Tests passing in place of interface usability.
- A simulated interface in place of the real running interface.
- A plan completed in place of actual completion.
- Partial implementation in place of full delivery.
- Developer subjective judgment in place of objective evidence.

Any item that fails acceptance must not be marked complete.

### 2. The five hard gates before delivery

All five gates must pass item by item; none may be skipped.

#### Gate 1: entry acceptance

Every feature must have a user-operable interface entry.

Allowed entries:
- Menu item
- Button
- Toolbar
- Keyboard shortcut
- Command entry
- Other explicit, operable interaction entries

Must provide:
1. Feature name.
2. Page or module it belongs to.
3. Entry location.
4. How the user triggers it.
5. The actual result after triggering.

Acceptance standard:

The user can find the entry and start the corresponding feature through it.

Code only, no entry: judged incomplete.

An entry that is invisible, unclickable, or untriggerable is likewise judged incomplete.

#### Gate 2: real-call acceptance

Every newly built module must be called by real business code.

Must provide:
1. Module name.
2. File path.
3. Caller file path.
4. The specific function or method called.
5. Call location and code reference.
6. Actual run result.

A module call-reference table must be established.

Import, registration, declaration, or file reference alone does not mean the feature is wired.

The module must be proven to enter the real business execution path.

Zero effective calls: judged incomplete.

#### Gate 3: complete user-path acceptance

Every feature must provide a complete end-to-end operation path.

Uniformly in this format:

Start state -> open page -> find entry -> perform operation -> enter data -> submit operation -> interface feedback -> data saved -> exit program -> restart program -> data recovery verification.

Must explain:
1. Where the user starts.
2. Which page is opened.
3. Which entry is clicked.
4. What operation is performed.
5. What feedback the interface shows.
6. Which file, database, or storage location the data is written to.
7. How successful saving is confirmed.
8. How data is re-read after restart.
9. Whether the data remains consistent.
10. How failures prompt and recover.

Features involving persistence must verify real saving and restart recovery.

Features with no persistence requirement must explicitly state their data lifecycle and design rationale.

An operation path that cannot be written completely, cannot actually be walked, loses data, or has inconsistent state is judged incomplete.

#### Gate 4: real-evidence acceptance

Every feature must provide evidence corresponding to its actual running state.

Preferred evidence:
- Real-device run screenshots.
- Real-interface screen recordings.
- UI Automation (UIA) control-tree originals.
- Actual operation logs.
- Database or file persistence verification results.
- Before/after restart state comparisons.

Evidence must correspond to a specific feature, a specific entry, and a specific operation result.

Prohibited:
- Design mockups passed off as run screenshots.
- Simulated data passed off as real data.
- Code screenshots passed off as feature evidence.
- Cloud rendering results passed off as local real-device results.
- Isolated screenshots that cannot correspond to an actual operation.

If the current execution environment cannot access a real device:

Must submit:
1. A local re-verification prompt.
2. Complete re-verification steps.
3. The list of features awaiting verification.
4. Expected interface and results.
5. Required runtime environment.
6. Acceptance-evidence collection requirements.

Such an item may only be marked "wired, awaiting real device".

It must not be marked "complete" or "accepted".

#### Gate 5: existing-feature regression acceptance

New-feature delivery must not break existing features.

Must:
1. Map the impact scope of this change.
2. Check the related existing features.
3. Execute the key operations of the original features.
4. Check that interface entries still work.
5. Check data reading, saving, and compatibility.
6. Check exception handling.
7. Record test results.

All-green automated tests are only auxiliary evidence for the regression gate.

All-green tests do not equal all five gates passing.

If an existing feature regresses, an entry fails, data is anomalous, or compatibility problems appear, the corresponding delivery must not pass.

### 3. Execution order: depth first; breadth must not impersonate full delivery

Adopt single-item penetrating delivery.

Advance only one feature at a time.

In this order:

1. Define the feature acceptance scope.
2. Establish the user entry.
3. Complete the real module calls.
4. Open the complete user operation path.
5. Verify data and state.
6. Obtain real-interface evidence.
7. Complete existing-feature regression.
8. Only after all five gates pass, move to the next item.

**Laying out large amounts of half-finished work at once, then packaging code volume, file count, or module count as completion progress, is prohibited.**

A current item that has not passed five-gate acceptance must not be moved into the completed list.

### 4. Scope management: no self-trimming

Before execution begins, a complete feature list must be established.

Every feature must have a unique number, avoiding omissions, duplicates, and scope substitution.

When the task scope exceeds current time, environment, resource, or technical conditions:

A trimming request must be submitted first.

A trimming request includes at least:
- The original feature scope.
- The specific items currently impossible to complete.
- The objective reasons they cannot be completed.
- The impact on user use.
- Technical dependencies and risks.
- The recommended core scope to keep.
- The recommended scope to defer or trim.

The user decides whether to trim.

Without the user's explicit approval, the delivery scope must not be reduced unilaterally.

**Unapproved deletions, skips, or substitute solutions do not constitute full delivery.**

### 5. Fixed three-column delivery report

Every report must use this structure.

The not-done column must come first, disclosing gaps with priority.

#### Column 1: not done

List:
- Features not yet implemented.
- Entries not yet established.
- Modules not yet wired.
- Items whose operation paths are not yet open.
- Evidence collection not yet completed.
- Regression items not yet passed.
- Current blocking reasons.
- Next handling measures.

Not-done items must not be concealed.

#### Column 2: wired, awaiting real device

List:
- Items with an actual interface entry.
- Items with real code calls.
- Items whose cloud-executable paths are complete.
- Items still lacking real-device screenshots or UIA evidence.
- The local re-verification prompt.
- The specific content awaiting real-device verification.

This column does not count toward the accepted-completion count.

#### Column 3: wired and visible on a real device

Only features that have passed all five hard gates may enter this column.

Each item attaches:
- Feature number.
- Entry location.
- Call references.
- Complete user path.
- Data saving and restart verification.
- Real-device evidence.
- Regression results.

Any missing evidence bars entry into this column.

### 6. State definitions and completion judgment

| State | Definition | Counts as complete |
|---|---|---|
| Not done | Not yet implemented or not yet wired | No |
| Wired, awaiting real device | Cloud implementation and path verified; real-device evidence missing | No |
| Wired and visible on a real device | All five hard gates passed | Yes |

The overall completion rate is calculated from column 3 only.

Column 2 must not be counted into the completion rate.

Code commit rate, module creation rate, or test pass rate must not substitute for the delivery completion rate.

### 7. Title and reporting discipline

Titles must truthfully reflect the actual delivery state.

"Full completion" may be used only when all of the following hold:

1. The original scope is fully covered.
2. The not-done column is empty.
3. The wired-awaiting-real-device column is empty.
4. All features have passed the five hard gates.
5. There is no unapproved trimming or omission.

Otherwise use:
- Stage delivery.
- Partial delivery.
- Awaiting real-device acceptance.
- Incomplete.
- Blocked items exist.

Vague wording must not mask an incomplete state.

### 8. Final execution instruction

From now on, all software development, module wiring completion, feature expansion, interface rework, and system delivery execute this contract by default.

No repeated user reminders are needed.

The user may directly use:

"Deliver by the five hard gates; if a gate is not passed, report incomplete."

On receiving that instruction:
- Do not lower the acceptance standard.
- Do not trim the task scope unilaterally.
- Do not substitute breadth for depth.
- Do not substitute tests for the real interface.
- Do not substitute code existence for real calls.
- Do not substitute cloud results for real-device acceptance.
- Do not conceal not-done items.
- Do not declare completion early.

**Final principle: better to explicitly report incomplete than to falsely report complete.**

The sole standard of delivery is not how much was done, but how many items truly passed acceptance.
