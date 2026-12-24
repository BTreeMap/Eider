---- MODULE Sync ----
(* Client sync against the items table (frontend/src/lib/sync.ts, src/db/items.rs).

   Server: seq is drawn at insert and a row becomes visible at commit; an
   insert can also roll back, leaving its seq unused. Lock = TRUE: append
   draws the seq under a per-user lock held until commit, so at most one
   insert of the user is in flight and the user's rows commit in seq order.
   Restore: the database goes back to an older backup, which holds the rows
   committed up to some seq; in-flight inserts are lost and the sequence
   stays past every seq drawn before (the restore step in
   docs/operations.md).
   Page: one SQL statement, so one snapshot. Known = TRUE: the page refuses a
   cursor whose row is gone. Otherwise it returns the first rows after the
   cursor in seq order, at least one when any exist and at most Limit (fewer
   when the byte budget ends it), and says whether more follow.

   Replica: the fold of the rows, with the cursor, in IndexedDB, shared by
   every tab of the user. The model keeps the rows themselves: the fold is a
   function of them, and folding a page is appending its rows.
   Tab: keeps a view (the rows its state was folded from and the cursor they
   reach). It loads the view from the replica, then for each page folds the
   rows and commits them with the cursor, until a page says no more. An empty
   page commits nothing, unless the vault is empty and the replica has no
   cursor yet: that commit makes other tabs stale. A failed
   request ends the sync with the view kept; the next sync continues from it.
   A failed commit makes the next sync load the view again, as Crash does. A
   tab can crash or reload at any step; the replica persists, the view does
   not.

   The server may refuse a tab's cursor at any fetch (its secret changed, or
   a restore lost the cursor's row); the tab then resets the replica and
   fetches everything again, once; a second refusal fails the sync. Allowing
   it at every fetch covers whenever a secret change happens.

   Not modeled: who writes the server rows (Insert is any writer, so the
   outbox is outside this model), a restore that lets seq values be drawn
   again, which the restore step prevents, and the replica of a device
   that keeps no copy: one tab's, empty at every load, so each load starts as
   a reset does.

   Atomic = TRUE: the page's fold and cursor are saved in one transaction.
   Cas = TRUE: that transaction commits only if no other tab wrote the replica
   since this tab's view was taken; otherwise the tab reloads its view.
   stale[t] abstracts the head tag: TRUE once another tab has written. *)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS MaxRows, Limit, Tabs, Atomic, Cas, Lock, Known

VARIABLES next, pending, committed, rows, cursor,
          view, vcursor, stale, pc, staged, resets, claim

vars == <<next, pending, committed, rows, cursor, view, vcursor, stale, pc, staged, resets, claim>>
server == <<next, pending, committed>>
tabs == <<view, vcursor, stale, pc, staged, resets, claim>>

RECURSIVE Sorted(_)
Sorted(S) == IF S = {} THEN <<>>
             ELSE LET m == CHOOSE x \in S : \A y \in S : x <= y
                  IN <<m>> \o Sorted(S \ {m})

Min(a, b) == IF a < b THEN a ELSE b

NoPage == [rows |-> <<>>, cursor |-> 0, more |-> FALSE, snap |-> {}]

Init ==
    /\ next = 1 /\ pending = {} /\ committed = {}
    /\ rows = <<>> /\ cursor = 0
    /\ view = [t \in Tabs |-> <<>>] /\ vcursor = [t \in Tabs |-> 0]
    /\ stale = [t \in Tabs |-> TRUE] /\ pc = [t \in Tabs |-> "load"]
    /\ staged = [t \in Tabs |-> NoPage] /\ resets = [t \in Tabs |-> 0]
    /\ claim = [t \in Tabs |-> {}]

Insert ==
    /\ next <= MaxRows /\ (Lock => pending = {})
    /\ pending' = pending \cup {next} /\ next' = next + 1
    /\ UNCHANGED <<committed, rows, cursor>> /\ UNCHANGED tabs

Commit(s) ==
    /\ s \in pending
    /\ pending' = pending \ {s} /\ committed' = committed \cup {s}
    /\ UNCHANGED <<next, rows, cursor>> /\ UNCHANGED tabs

Rollback(s) ==
    /\ s \in pending
    /\ pending' = pending \ {s}
    /\ UNCHANGED <<next, committed, rows, cursor>> /\ UNCHANGED tabs

Restore(k) ==
    /\ committed' = {s \in committed : s <= k} /\ pending' = {}
    /\ UNCHANGED <<next, rows, cursor>> /\ UNCHANGED tabs

\* A write by tab t makes every other tab's view stale.
Wrote(t) == stale' = [u \in Tabs |-> u # t]

Goto(t, p) == pc' = [pc EXCEPT ![t] = p]

\* After saving a page: fetch the next, or finish with the page's snapshot.
\* staged and claim are cleared once nothing reads them, to keep the state
\* space small; a page keeps its snapshot only when it is the last.
Saved(t) ==
    /\ staged' = [staged EXCEPT ![t] = NoPage]
    /\ IF staged[t].more THEN Goto(t, "fetch") /\ UNCHANGED claim
       ELSE Goto(t, "done") /\ claim' = [claim EXCEPT ![t] = staged[t].snap]

Drop(t) == staged' = [staged EXCEPT ![t] = NoPage] /\ claim' = [claim EXCEPT ![t] = {}]

Load(t) ==
    /\ pc[t] = "load"
    /\ view' = [view EXCEPT ![t] = rows] /\ vcursor' = [vcursor EXCEPT ![t] = cursor]
    /\ stale' = [stale EXCEPT ![t] = FALSE] /\ Goto(t, "fetch")
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, staged, resets, claim>>

Fetch(t) ==
    /\ pc[t] = "fetch"
    /\ Known => (vcursor[t] = 0 \/ vcursor[t] \in committed)
    /\ LET after == Sorted({s \in committed : s > vcursor[t]})
       IN \E n \in IF after = <<>> THEN {0} ELSE 1..Min(Limit, Len(after)) :
            staged' = [staged EXCEPT ![t] =
                       [rows |-> SubSeq(after, 1, n),
                        cursor |-> IF n = 0 THEN vcursor[t] ELSE after[n],
                        more |-> n < Len(after),
                        snap |-> IF n < Len(after) THEN {} ELSE committed]]
    /\ Goto(t, "append")
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale, resets, claim>>

\* An empty page's cursor is the tab's own: nothing to write, other tabs stay
\* current. Cursor 0 stands for both none yet, which is written, and the start
\* of an empty vault, which is not.
SavePage(t) ==
    /\ pc[t] = "append"
    /\ \/ /\ staged[t].rows = <<>>
          /\ Saved(t) /\ UNCHANGED <<rows, cursor, view, vcursor, stale>>
       \/ /\ staged[t].rows # <<>> \/ vcursor[t] = 0
          /\ IF Cas /\ stale[t]
               THEN Goto(t, "load") /\ Drop(t) /\ UNCHANGED <<rows, cursor, view, vcursor, stale>>
               ELSE /\ rows' = rows \o staged[t].rows
                    /\ view' = [view EXCEPT ![t] = @ \o staged[t].rows]
                    /\ Wrote(t)
                    /\ IF Atomic
                         THEN /\ cursor' = staged[t].cursor
                              /\ vcursor' = [vcursor EXCEPT ![t] = staged[t].cursor]
                              /\ Saved(t)
                         ELSE UNCHANGED <<cursor, vcursor, staged, claim>> /\ Goto(t, "cursor")
    /\ UNCHANGED server /\ UNCHANGED resets

SaveCursor(t) ==
    /\ pc[t] = "cursor"
    /\ cursor' = staged[t].cursor /\ vcursor' = [vcursor EXCEPT ![t] = staged[t].cursor]
    /\ Wrote(t) /\ Saved(t)
    /\ UNCHANGED server /\ UNCHANGED <<rows, view, resets>>

\* A later sync, after success or failure, continues from the tab's view.
Again(t) ==
    /\ pc[t] \in {"done", "failed"}
    /\ Goto(t, "fetch") /\ Drop(t) /\ resets' = [resets EXCEPT ![t] = 0]
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale>>

\* A failed fetch: the sync ends, and the view and its head are kept. A failed
\* commit writes nothing and loses the head, as Crash does.
Abort(t) ==
    /\ pc[t] = "fetch"
    /\ Goto(t, "fetch") /\ Drop(t) /\ resets' = [resets EXCEPT ![t] = 0]
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale>>

Rejected(t) ==
    /\ pc[t] = "fetch"
    /\ IF resets[t] = 0
         THEN /\ rows' = <<>> /\ cursor' = 0
              /\ view' = [view EXCEPT ![t] = <<>>] /\ vcursor' = [vcursor EXCEPT ![t] = 0]
              /\ Wrote(t) /\ resets' = [resets EXCEPT ![t] = 1] /\ Goto(t, "fetch")
         ELSE /\ Goto(t, "failed") /\ UNCHANGED <<rows, cursor, view, vcursor, stale, resets>>
    /\ UNCHANGED server /\ UNCHANGED <<staged, claim>>

\* Reload or failed commit: the tab's view is lost, the replica persists.
Crash(t) ==
    /\ pc[t] # "load"
    /\ Goto(t, "load") /\ Drop(t) /\ resets' = [resets EXCEPT ![t] = 0]
    /\ UNCHANGED server /\ UNCHANGED <<rows, cursor, view, vcursor, stale>>

Next ==
    \/ Insert \/ \E s \in pending : Commit(s) \/ Rollback(s)
    \/ \E k \in 0..(next - 1) : Restore(k)
    \/ \E t \in Tabs : Load(t) \/ Fetch(t) \/ SavePage(t) \/ SaveCursor(t)
                       \/ Again(t) \/ Abort(t) \/ Rejected(t) \/ Crash(t)

Spec == Init /\ [][Next]_vars

\* Tabs are interchangeable, so TLC checks one state per permutation of them.
Swaps == Permutations(Tabs)

\* A successful sync leaves the tab folded from exactly the rows of its
\* snapshot, in seq order, so each identity has its newest row.
SyncCorrect == \A t \in Tabs : pc[t] = "done" => view[t] = Sorted(claim[t])

\* The replica never folds a row twice, and folds them in seq order.
Ordered == \A i \in 1..(Len(rows) - 1) : rows[i] < rows[i + 1]

\* A tab no other tab has written behind sees the replica as it is.
Faithful == \A t \in Tabs :
    (pc[t] \in {"fetch", "append"} /\ ~stale[t]) => view[t] = rows /\ vcursor[t] = cursor

TypeOK == /\ cursor \in 0..MaxRows /\ \A t \in Tabs : resets[t] \in {0, 1}
          /\ \A t \in Tabs : pc[t] \in {"load", "fetch", "append", "cursor", "done", "failed"}

\* Bounds the duplicates a broken replica can pile up; not needed when correct.
Bounded == Len(rows) <= MaxRows + 2 /\ \A t \in Tabs : Len(view[t]) <= MaxRows + 2
====
