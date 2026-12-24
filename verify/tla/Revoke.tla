---- MODULE Revoke ----
(* Concurrent passkey revokes (src/db/credentials.rs, revoke).

   One statement per revoke:
     WITH active AS (SELECT id ... WHERE user_id = $1 AND revoked_at IS NULL
                     ORDER BY id FOR NO KEY UPDATE),
          revoked AS (UPDATE ... WHERE id = $2 AND id IN (SELECT id FROM active)
                      AND (SELECT count of active) > 1)
   Postgres semantics modeled: the statement snapshot is taken at start; rows
   matching it are locked one by one in id order; after acquiring a lock the
   row's latest committed version is rechecked (EvalPlanQual) and skipped if no
   longer active; the update commits and all locks are released at the end.
   Registrations insert new active rows at any time without locks; rows
   inserted after a snapshot are not part of it. Credential ids are random, so
   new rows land anywhere in id order. A statement that fails or is cancelled
   changes nothing, so it needs no action of its own. A rename updates one
   active row's label under the same row lock: it never changes the active set
   and holds one lock at a time, so it can delay a revoke but not deadlock it.
   The same holds for a sign-in, which updates last_challenge.
   Deleting a user (users::purge) removes all of its rows and is left out: the
   invariant is about users that still exist.

   UseLocks = FALSE models the same statement without FOR NO KEY UPDATE. *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS UseLocks

Initial == {1, 3, 5}
Extra == {2, 4}                 \* registered concurrently, between existing ids
Plan == <<1, 3, 5, 4, 2>>       \* revoker i targets credential Plan[i]
Revokers == 1..Len(Plan)
Creds == Initial \cup Extra
None == 0

VARIABLES active, added, owner, pc, todo, locked, outcome

vars == <<active, added, owner, pc, todo, locked, outcome>>

RECURSIVE Sorted(_)
Sorted(S) == IF S = {} THEN <<>>
             ELSE LET m == CHOOSE x \in S : \A y \in S : x <= y
                  IN <<m>> \o Sorted(S \ {m})

Init ==
    /\ active = Initial /\ added = {}
    /\ owner = [c \in Creds |-> None]
    /\ pc = [r \in Revokers |-> "start"]
    /\ todo = [r \in Revokers |-> <<>>]
    /\ locked = [r \in Revokers |-> {}]
    /\ outcome = [r \in Revokers |-> "none"]

Register(c) ==
    /\ c \in Extra \ added
    /\ active' = active \cup {c} /\ added' = added \cup {c}
    /\ UNCHANGED <<owner, pc, todo, locked, outcome>>

Start(r) ==
    /\ pc[r] = "start"
    /\ todo' = [todo EXCEPT ![r] = Sorted(active)]
    /\ pc' = [pc EXCEPT ![r] = "lock"]
    /\ UNCHANGED <<active, added, owner, locked, outcome>>

Lock(r) ==
    /\ pc[r] = "lock" /\ todo[r] # <<>>
    /\ LET x == Head(todo[r]) IN
       IF UseLocks
         THEN /\ owner[x] \in {None, r}
              /\ owner' = [owner EXCEPT ![x] = r]
              /\ locked' = [locked EXCEPT ![r] =
                              IF x \in active THEN @ \cup {x} ELSE @]
         ELSE /\ locked' = [locked EXCEPT ![r] = @ \cup {x}]
              /\ UNCHANGED owner
    /\ todo' = [todo EXCEPT ![r] = Tail(@)]
    /\ UNCHANGED <<active, added, pc, outcome>>

Decide(r) ==
    /\ pc[r] = "lock" /\ todo[r] = <<>>
    /\ LET t == Plan[r] IN
       IF t \in locked[r] /\ Cardinality(locked[r]) > 1
         THEN active' = active \ {t} /\ outcome' = [outcome EXCEPT ![r] = "done"]
         ELSE /\ UNCHANGED active
              /\ outcome' = [outcome EXCEPT ![r] =
                               IF t \in locked[r] THEN "last" ELSE "missing"]
    /\ owner' = [c \in Creds |-> IF owner[c] = r THEN None ELSE owner[c]]
    /\ pc' = [pc EXCEPT ![r] = "end"]
    /\ UNCHANGED <<added, todo, locked>>

Finished ==
    /\ \A r \in Revokers : pc[r] = "end"
    /\ added = Extra
    /\ UNCHANGED vars

Next ==
    \/ \E c \in Extra : Register(c)
    \/ \E r \in Revokers : Start(r) \/ Lock(r) \/ Decide(r)
    \/ Finished

Spec == Init /\ [][Next]_vars /\ \A r \in Revokers : WF_vars(Start(r) \/ Lock(r) \/ Decide(r))

\* A user always keeps at least one active passkey.
KeepsOne == active # {}

\* Every revoke finishes: ordered locking cannot deadlock.
AllFinish == <>(\A r \in Revokers : pc[r] = "end")
====
