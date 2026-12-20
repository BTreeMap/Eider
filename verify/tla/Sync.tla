---- MODULE Sync ----
(* Client sync against the items table (frontend/src/lib/sync.ts, src/db/items.rs).

   Server: seq is allocated at insert and a row becomes visible at commit, so
   commits, and therefore visibility, can happen out of seq order.
   Page: one SQL statement, so one snapshot. Rows with seq > cursor in seq order,
   at most Limit of them; total = count of visible rows, sent only when nothing
   follows the page.

   Replica: the fold of the rows, with the cursor and row count, in IndexedDB,
   shared by every tab of the user. The model keeps the rows themselves: the
   fold is a function of them, and folding a page is appending its rows.
   Tab: keeps a view (the rows its state was folded from and the cursor they
   reach). It loads the view from the replica, then for each page folds the
   rows and commits them with the cursor. On the last page it compares its row
   count with total. A mismatch resets the replica and fetches everything
   again, once; a second mismatch fails the sync. A failed request ends the
   sync with the view kept; the next sync continues from it. A failed commit
   makes the next sync load the view again, as Crash does. A tab can crash or
   reload at any step; the replica persists, the view does not.

   The server may reject a tab's cursor at any fetch (its secret changed); the
   tab then resets once, as on a count mismatch. Allowing it at every fetch
   covers whenever a secret change happens.

   Not modeled: who writes the server rows (Insert is any writer, so the
   outbox is outside this model), a database restore that reuses seq values,
   which the code assumes never happens, and the replica of a device that keeps
   no copy: one tab's, empty at every load, so each load starts as a reset does.

   Atomic = TRUE: the page's fold, cursor and count are saved in one transaction.
   Cas = TRUE: that transaction commits only if no other tab wrote the replica
   since this tab's view was taken; otherwise the tab reloads its view.
   stale[t] abstracts the head tag: TRUE once another tab has written. *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS MaxRows, Limit, Tabs, Atomic, Cas

VARIABLES next, pending, committed, rows, cursor,
          view, vcursor, stale, pc, staged, resets, claim

vars == <<next, pending, committed, rows, cursor, view, vcursor, stale, pc, staged, resets, claim>>
server == <<next, pending, committed>>
tabs == <<view, vcursor, stale, pc, staged, resets, claim>>

RECURSIVE Sorted(_)
Sorted(S) == IF S = {} THEN <<>>
             ELSE LET m == CHOOSE x \in S : \A y \in S : x <= y
                  IN <<m>> \o Sorted(S \ {m})

Take(s, n) == SubSeq(s, 1, IF Len(s) < n THEN Len(s) ELSE n)

NoPage == [rows |-> <<>>, cursor |-> 0, total |-> -1, snap |-> {}]

Init ==
    /\ next = 1 /\ pending = {} /\ committed = {}
    /\ rows = <<>> /\ cursor = 0
    /\ view = [t \in Tabs |-> <<>>] /\ vcursor = [t \in Tabs |-> 0]
    /\ stale = [t \in Tabs |-> TRUE] /\ pc = [t \in Tabs |-> "load"]
    /\ staged = [t \in Tabs |-> NoPage] /\ resets = [t \in Tabs |-> 0]
    /\ claim = [t \in Tabs |-> {}]

Insert ==
    /\ next <= MaxRows
    /\ pending' = pending \cup {next} /\ next' = next + 1
    /\ UNCHANGED <<committed, rows, cursor>> /\ UNCHANGED tabs

Commit(s) ==
    /\ s \in pending
    /\ pending' = pending \ {s} /\ committed' = committed \cup {s}
    /\ UNCHANGED <<next, rows, cursor>> /\ UNCHANGED tabs

\* A write by tab t makes every other tab's view stale.
Wrote(t) == stale' = [u \in Tabs |-> u # t]

Goto(t, p) == pc' = [pc EXCEPT ![t] = p]

After(p) == IF p.total = -1 THEN "fetch" ELSE "check"

Load(t) ==
    /\ pc[t] = "load"
    /\ view' = [view EXCEPT ![t] = rows] /\ vcursor' = [vcursor EXCEPT ![t] = cursor]
    /\ stale' = [stale EXCEPT ![t] = FALSE] /\ Goto(t, "fetch")
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, staged, resets, claim>>

Fetch(t) ==
    /\ pc[t] = "fetch"
    /\ LET after == Sorted({s \in committed : s > vcursor[t]})
           page == Take(after, Limit)
       IN staged' = [staged EXCEPT ![t] =
                     [rows |-> page,
                      cursor |-> IF page = <<>> THEN vcursor[t] ELSE page[Len(page)],
                      total |-> IF Len(after) <= Limit THEN Cardinality(committed) ELSE -1,
                      snap |-> committed]]
    /\ Goto(t, "append")
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale, resets, claim>>

SavePage(t) ==
    /\ pc[t] = "append"
    /\ IF Cas /\ stale[t]
         THEN Goto(t, "load") /\ UNCHANGED <<rows, cursor, view, vcursor, stale>>
         ELSE /\ rows' = rows \o staged[t].rows
              /\ view' = [view EXCEPT ![t] = @ \o staged[t].rows]
              /\ Wrote(t)
              /\ IF Atomic
                   THEN /\ cursor' = staged[t].cursor
                        /\ vcursor' = [vcursor EXCEPT ![t] = staged[t].cursor]
                        /\ Goto(t, After(staged[t]))
                   ELSE UNCHANGED <<cursor, vcursor>> /\ Goto(t, "cursor")
    /\ UNCHANGED server /\ UNCHANGED <<staged, resets, claim>>

SaveCursor(t) ==
    /\ pc[t] = "cursor"
    /\ cursor' = staged[t].cursor /\ vcursor' = [vcursor EXCEPT ![t] = staged[t].cursor]
    /\ Wrote(t) /\ Goto(t, After(staged[t]))
    /\ UNCHANGED server /\ UNCHANGED <<rows, view, staged, resets, claim>>

Check(t) ==
    /\ pc[t] = "check"
    /\ IF Len(view[t]) = staged[t].total
         THEN /\ Goto(t, "done") /\ claim' = [claim EXCEPT ![t] = staged[t].snap]
              /\ UNCHANGED <<rows, cursor, view, vcursor, stale, resets>>
         ELSE IF resets[t] = 0
           THEN /\ rows' = <<>> /\ cursor' = 0
                /\ view' = [view EXCEPT ![t] = <<>>] /\ vcursor' = [vcursor EXCEPT ![t] = 0]
                /\ Wrote(t) /\ resets' = [resets EXCEPT ![t] = 1] /\ Goto(t, "fetch")
                /\ UNCHANGED claim
           ELSE /\ Goto(t, "failed")
                /\ UNCHANGED <<rows, cursor, view, vcursor, stale, resets, claim>>
    /\ UNCHANGED server /\ UNCHANGED staged

\* A later sync, after success or failure, continues from the tab's view.
Again(t) ==
    /\ pc[t] \in {"done", "failed"}
    /\ Goto(t, "fetch")
    /\ staged' = [staged EXCEPT ![t] = NoPage] /\ resets' = [resets EXCEPT ![t] = 0]
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale, claim>>

\* A failed fetch, an aborted transaction or a failed reset: no write happens,
\* the sync ends, and the view and its head are kept.
Abort(t) ==
    /\ pc[t] \in {"fetch", "append", "check"}
    /\ Goto(t, "fetch")
    /\ staged' = [staged EXCEPT ![t] = NoPage] /\ resets' = [resets EXCEPT ![t] = 0]
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale, claim>>

Rejected(t) ==
    /\ pc[t] = "fetch"
    /\ IF resets[t] = 0
         THEN /\ rows' = <<>> /\ cursor' = 0
              /\ view' = [view EXCEPT ![t] = <<>>] /\ vcursor' = [vcursor EXCEPT ![t] = 0]
              /\ Wrote(t) /\ resets' = [resets EXCEPT ![t] = 1] /\ Goto(t, "fetch")
         ELSE /\ Goto(t, "failed") /\ UNCHANGED <<rows, cursor, view, vcursor, stale, resets>>
    /\ UNCHANGED server /\ UNCHANGED <<staged, claim>>

\* Reload: the tab's memory is lost, the replica persists.
Crash(t) ==
    /\ pc[t] # "load"
    /\ Goto(t, "load")
    /\ staged' = [staged EXCEPT ![t] = NoPage] /\ resets' = [resets EXCEPT ![t] = 0]
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale, claim>>

Next ==
    \/ Insert \/ \E s \in pending : Commit(s)
    \/ \E t \in Tabs : Load(t) \/ Fetch(t) \/ SavePage(t) \/ SaveCursor(t)
                       \/ Check(t) \/ Again(t) \/ Abort(t) \/ Rejected(t) \/ Crash(t)

Spec == Init /\ [][Next]_vars

\* A successful sync leaves the tab folded from exactly the rows of its
\* snapshot, in seq order, so each identity has its newest row.
SyncCorrect == \A t \in Tabs : pc[t] = "done" => view[t] = Sorted(claim[t])

\* The replica never folds a row twice, and folds them in seq order.
Ordered == \A i \in 1..(Len(rows) - 1) : rows[i] < rows[i + 1]

\* A tab no other tab has written behind sees the replica as it is.
Faithful == \A t \in Tabs :
    (pc[t] \in {"fetch", "append", "check"} /\ ~stale[t]) => view[t] = rows /\ vcursor[t] = cursor

TypeOK == /\ cursor \in 0..MaxRows /\ \A t \in Tabs : resets[t] \in {0, 1}
          /\ \A t \in Tabs : pc[t] \in {"load", "fetch", "append", "cursor", "check", "done", "failed"}

\* Bounds the duplicates a broken replica can pile up; not needed when correct.
Bounded == Len(rows) <= MaxRows + 2 /\ \A t \in Tabs : Len(view[t]) <= MaxRows + 2
====
