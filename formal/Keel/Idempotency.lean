namespace Keel.Idempotency

def MIN_LEASE_DURATION_MS : Nat := 60000

def MAX_LEASE_DURATION_MS : Nat := 86400000

def isValidStatusCode (code : Nat) : Bool := decide (200 ≤ code ∧ code ≤ 299)

def isValidLeaseDuration (ms : Nat) : Bool :=
  decide (MIN_LEASE_DURATION_MS ≤ ms ∧ ms ≤ MAX_LEASE_DURATION_MS)

structure IdempotencySlotKey where
  tenantId : Nat
  scope : String
  key : String
  deriving DecidableEq, Repr

structure KeyInput where
  slot : IdempotencySlotKey
  requestHash : String
  deriving DecidableEq, Repr

structure LeaseClaim where
  slot : IdempotencySlotKey
  requestHash : String
  fencingToken : Nat
  deriving DecidableEq, Repr

inductive Entry
  | inProgress (requestHash : String) (fencingToken : Nat) (leasedAtMs : Int)
  | completed (requestHash : String) (responseStatus : Nat) (responseBody : String)
  deriving DecidableEq, Repr

structure StoreState where
  nextToken : Nat := 1
  entries : List (IdempotencySlotKey × Entry) := []
  deriving DecidableEq, Repr

inductive AcquireOutcome
  | acquired (claim : LeaseClaim)
  | replay (status : Nat) (body : String)
  | conflict
  | inProgress
  deriving DecidableEq, Repr

inductive SettleOutcome
  | settled
  | leaseLost
  deriving DecidableEq, Repr

def isLeaseExpired (leasedAtMs nowMs : Int) (leaseDurationMs : Nat) : Bool :=
  decide (nowMs - leasedAtMs ≥ (leaseDurationMs : Int))

def lookupEntry (state : StoreState) (slot : IdempotencySlotKey) : Option Entry :=
  state.entries.lookup slot

def deleteEntry (state : StoreState) (slot : IdempotencySlotKey) : StoreState :=
  { state with entries := state.entries.filter fun item => item.1 != slot }

def setEntry (state : StoreState) (slot : IdempotencySlotKey) (entry : Entry) : StoreState :=
  { state with entries := (slot, entry) :: (deleteEntry state slot).entries }

def startLease (state : StoreState) (nowMs : Int) (input : KeyInput) :
    AcquireOutcome × StoreState :=
  (.acquired
      { slot := input.slot, requestHash := input.requestHash, fencingToken := state.nextToken },
    setEntry { state with nextToken := state.nextToken + 1 } input.slot
      (.inProgress input.requestHash state.nextToken nowMs))

def acquire (state : StoreState) (leaseDurationMs : Nat) (nowMs : Int) (input : KeyInput) :
    AcquireOutcome × StoreState :=
  match lookupEntry state input.slot with
  | none => startLease state nowMs input
  | some (.inProgress requestHash _ leasedAtMs) =>
    if requestHash ≠ input.requestHash then (.conflict, state)
    else if isLeaseExpired leasedAtMs nowMs leaseDurationMs then startLease state nowMs input
    else (.inProgress, state)
  | some (.completed requestHash status body) =>
    if requestHash ≠ input.requestHash then (.conflict, state)
    else (.replay status body, state)

def holdsLease (state : StoreState) (claim : LeaseClaim) : Bool :=
  match lookupEntry state claim.slot with
  | some (.inProgress requestHash fencingToken _) =>
    requestHash == claim.requestHash && fencingToken == claim.fencingToken
  | _ => false

def complete (state : StoreState) (txTenantId : Nat) (claim : LeaseClaim) (status : Nat)
    (body : String) : Option (SettleOutcome × StoreState) :=
  if txTenantId ≠ claim.slot.tenantId then none
  else if holdsLease state claim then
    some (.settled, setEntry state claim.slot (.completed claim.requestHash status body))
  else some (.leaseLost, state)

def release (state : StoreState) (claim : LeaseClaim) : SettleOutcome × StoreState :=
  if holdsLease state claim then (.settled, deleteEntry state claim.slot)
  else (.leaseLost, state)

def TokensIssued (state : StoreState) : Prop :=
  ∀ (slot : IdempotencySlotKey) (requestHash : String) (fencingToken : Nat) (leasedAtMs : Int),
    lookupEntry state slot = some (.inProgress requestHash fencingToken leasedAtMs) →
      fencingToken < state.nextToken

theorem lookup_filter_ne_self (slot : IdempotencySlotKey)
    (entries : List (IdempotencySlotKey × Entry)) :
    (entries.filter fun item => item.1 != slot).lookup slot = none := by
  induction entries with
  | nil => rfl
  | cons item entries ih =>
    by_cases h : item.1 = slot
    · simp [h, ih]
    · have hNe : (slot == item.1) = false := beq_eq_false_iff_ne.mpr (Ne.symm h)
      simp [h, List.lookup, hNe, ih]

theorem lookup_filter_ne_other (slot other : IdempotencySlotKey) (hNe : slot ≠ other)
    (entries : List (IdempotencySlotKey × Entry)) :
    (entries.filter fun item => item.1 != slot).lookup other = entries.lookup other := by
  induction entries with
  | nil => rfl
  | cons item entries ih =>
    by_cases h : item.1 = slot
    · have hOther : (other == item.1) = false :=
        beq_eq_false_iff_ne.mpr fun hEq => hNe (h.symm.trans hEq.symm)
      simp only [List.filter_cons, h, bne_self_eq_false, Bool.false_eq_true, ite_false, ih,
        List.lookup]
      rw [← h, hOther]
    · simp only [List.filter_cons, bne_iff_ne.mpr h, ite_true, List.lookup, ih]

theorem lookupEntry_deleteEntry_self (state : StoreState) (slot : IdempotencySlotKey) :
    lookupEntry (deleteEntry state slot) slot = none :=
  lookup_filter_ne_self slot state.entries

theorem lookupEntry_deleteEntry_other (state : StoreState) (slot other : IdempotencySlotKey)
    (hNe : slot ≠ other) :
    lookupEntry (deleteEntry state slot) other = lookupEntry state other :=
  lookup_filter_ne_other slot other hNe state.entries

theorem lookupEntry_setEntry_self (state : StoreState) (slot : IdempotencySlotKey)
    (entry : Entry) : lookupEntry (setEntry state slot entry) slot = some entry := by
  simp [lookupEntry, setEntry]

theorem lookupEntry_setEntry_other (state : StoreState) (slot other : IdempotencySlotKey)
    (entry : Entry) (hNe : slot ≠ other) :
    lookupEntry (setEntry state slot entry) other = lookupEntry state other := by
  have hBeq : (other == slot) = false := beq_eq_false_iff_ne.mpr hNe.symm
  simp only [lookupEntry, setEntry, List.lookup, hBeq]
  exact lookup_filter_ne_other slot other hNe state.entries

theorem lookupEntry_startLease_self (state : StoreState) (nowMs : Int) (input : KeyInput) :
    lookupEntry (startLease state nowMs input).2 input.slot =
      some (.inProgress input.requestHash state.nextToken nowMs) :=
  lookupEntry_setEntry_self _ _ _

theorem acquire_empty_acquires :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs : Int) (input : KeyInput),
      lookupEntry state input.slot = none →
        let result := acquire state leaseDurationMs nowMs input
        result.1 = .acquired
            { slot := input.slot, requestHash := input.requestHash,
              fencingToken := state.nextToken } ∧
          result.2.nextToken = state.nextToken + 1 ∧
          lookupEntry result.2 input.slot =
            some (.inProgress input.requestHash state.nextToken nowMs) := by
  intro state leaseDurationMs nowMs input hEmpty
  have hStep : acquire state leaseDurationMs nowMs input = startLease state nowMs input := by
    simp [acquire, hEmpty]
  simp only [hStep]
  exact ⟨rfl, rfl, lookupEntry_startLease_self state nowMs input⟩

def entryRequestHash : Entry → String
  | .inProgress requestHash _ _ => requestHash
  | .completed requestHash _ _ => requestHash

theorem acquire_payload_mismatch_conflicts :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs : Int) (input : KeyInput)
      (entry : Entry),
      lookupEntry state input.slot = some entry → entryRequestHash entry ≠ input.requestHash →
        acquire state leaseDurationMs nowMs input = (.conflict, state) := by
  intro state leaseDurationMs nowMs input entry hEntry hHash
  cases entry <;> simp_all [acquire, entryRequestHash]

theorem acquire_active_lease_blocks :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs leasedAtMs : Int) (input : KeyInput)
      (fencingToken : Nat),
      lookupEntry state input.slot =
          some (.inProgress input.requestHash fencingToken leasedAtMs) →
        nowMs - leasedAtMs < (leaseDurationMs : Int) →
          acquire state leaseDurationMs nowMs input = (.inProgress, state) := by
  intro state leaseDurationMs nowMs leasedAtMs input fencingToken hEntry hActive
  have hNotExpired : isLeaseExpired leasedAtMs nowMs leaseDurationMs = false :=
    decide_eq_false (Int.not_le.mpr hActive)
  simp [acquire, hEntry, hNotExpired]

theorem acquire_expired_eq_startLease (state : StoreState) (leaseDurationMs : Nat)
    (nowMs leasedAtMs : Int) (input : KeyInput) (fencingToken : Nat)
    (hEntry : lookupEntry state input.slot =
      some (.inProgress input.requestHash fencingToken leasedAtMs))
    (hExpired : (leaseDurationMs : Int) ≤ nowMs - leasedAtMs) :
    acquire state leaseDurationMs nowMs input = startLease state nowMs input := by
  have hLease : isLeaseExpired leasedAtMs nowMs leaseDurationMs = true := decide_eq_true hExpired
  simp [acquire, hEntry, hLease]

theorem acquire_expired_lease_issues_fresh_token :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs leasedAtMs : Int) (input : KeyInput)
      (oldToken : Nat),
      TokensIssued state →
      lookupEntry state input.slot = some (.inProgress input.requestHash oldToken leasedAtMs) →
      (leaseDurationMs : Int) ≤ nowMs - leasedAtMs →
        let result := acquire state leaseDurationMs nowMs input
        result.1 = .acquired
            { slot := input.slot, requestHash := input.requestHash,
              fencingToken := state.nextToken } ∧
          oldToken < state.nextToken ∧
          result.2.nextToken = state.nextToken + 1 ∧
          lookupEntry result.2 input.slot =
            some (.inProgress input.requestHash state.nextToken nowMs) := by
  intro state leaseDurationMs nowMs leasedAtMs input oldToken hIssued hEntry hExpired
  simp only [acquire_expired_eq_startLease state leaseDurationMs nowMs leasedAtMs input oldToken
    hEntry hExpired]
  exact ⟨rfl, hIssued _ _ _ _ hEntry, rfl, lookupEntry_startLease_self state nowMs input⟩

theorem stale_claim_not_held_after_takeover (state : StoreState) (leaseDurationMs : Nat)
    (nowMs leasedAtMs : Int) (oldClaim : LeaseClaim) (hIssued : TokensIssued state)
    (hEntry : lookupEntry state oldClaim.slot =
      some (.inProgress oldClaim.requestHash oldClaim.fencingToken leasedAtMs))
    (hExpired : (leaseDurationMs : Int) ≤ nowMs - leasedAtMs) :
    let input : KeyInput := { slot := oldClaim.slot, requestHash := oldClaim.requestHash }
    holdsLease (acquire state leaseDurationMs nowMs input).2 oldClaim = false ∧
      lookupEntry (acquire state leaseDurationMs nowMs input).2 oldClaim.slot =
        some (.inProgress oldClaim.requestHash state.nextToken nowMs) := by
  intro input
  have hFresh := acquire_expired_lease_issues_fresh_token state leaseDurationMs nowMs leasedAtMs
    input oldClaim.fencingToken hIssued hEntry hExpired
  have hNe : state.nextToken ≠ oldClaim.fencingToken := Nat.ne_of_gt hFresh.2.1
  have hLookup : lookupEntry (acquire state leaseDurationMs nowMs input).2 oldClaim.slot =
      some (.inProgress oldClaim.requestHash state.nextToken nowMs) := hFresh.2.2.2
  exact ⟨by simp [holdsLease, hLookup, hNe], hLookup⟩

theorem stale_token_complete_rejected_after_takeover :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs leasedAtMs : Int)
      (oldClaim : LeaseClaim) (status : Nat) (body : String),
      TokensIssued state →
      lookupEntry state oldClaim.slot =
          some (.inProgress oldClaim.requestHash oldClaim.fencingToken leasedAtMs) →
      (leaseDurationMs : Int) ≤ nowMs - leasedAtMs →
        let takenOver := (acquire state leaseDurationMs nowMs
          { slot := oldClaim.slot, requestHash := oldClaim.requestHash }).2
        complete takenOver oldClaim.slot.tenantId oldClaim status body =
            some (.leaseLost, takenOver) ∧
          lookupEntry takenOver oldClaim.slot =
            some (.inProgress oldClaim.requestHash state.nextToken nowMs) := by
  intro state leaseDurationMs nowMs leasedAtMs oldClaim status body hIssued hEntry hExpired
  obtain ⟨hNotHeld, hLookup⟩ := stale_claim_not_held_after_takeover state leaseDurationMs nowMs
    leasedAtMs oldClaim hIssued hEntry hExpired
  exact ⟨by simp [complete, hNotHeld], hLookup⟩

theorem stale_token_release_rejected_after_takeover :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs leasedAtMs : Int)
      (oldClaim : LeaseClaim),
      TokensIssued state →
      lookupEntry state oldClaim.slot =
          some (.inProgress oldClaim.requestHash oldClaim.fencingToken leasedAtMs) →
      (leaseDurationMs : Int) ≤ nowMs - leasedAtMs →
        let takenOver := (acquire state leaseDurationMs nowMs
          { slot := oldClaim.slot, requestHash := oldClaim.requestHash }).2
        release takenOver oldClaim = (.leaseLost, takenOver) ∧
          lookupEntry takenOver oldClaim.slot =
            some (.inProgress oldClaim.requestHash state.nextToken nowMs) := by
  intro state leaseDurationMs nowMs leasedAtMs oldClaim hIssued hEntry hExpired
  obtain ⟨hNotHeld, hLookup⟩ := stale_claim_not_held_after_takeover state leaseDurationMs nowMs
    leasedAtMs oldClaim hIssued hEntry hExpired
  exact ⟨by simp [release, hNotHeld], hLookup⟩

theorem completed_entry_always_replays_same_hash :
    ∀ (state : StoreState) (leaseDurationMs : Nat) (nowMs : Int) (input : KeyInput)
      (status : Nat) (body : String),
      lookupEntry state input.slot = some (.completed input.requestHash status body) →
        acquire state leaseDurationMs nowMs input = (.replay status body, state) := by
  intro state leaseDurationMs nowMs input status body hEntry
  simp [acquire, hEntry]

theorem completed_entry_immutable_on_complete :
    ∀ (state : StoreState) (claim : LeaseClaim) (requestHash : String)
      (oldStatus newStatus : Nat) (oldBody newBody : String),
      lookupEntry state claim.slot = some (.completed requestHash oldStatus oldBody) →
        complete state claim.slot.tenantId claim newStatus newBody =
          some (.leaseLost, state) := by
  intro state claim requestHash oldStatus newStatus oldBody newBody hEntry
  simp [complete, holdsLease, hEntry]

theorem completed_entry_immutable_on_release :
    ∀ (state : StoreState) (claim : LeaseClaim) (requestHash : String) (status : Nat)
      (body : String),
      lookupEntry state claim.slot = some (.completed requestHash status body) →
        release state claim = (.leaseLost, state) := by
  intro state claim requestHash status body hEntry
  simp [release, holdsLease, hEntry]

theorem complete_cross_tenant_tx_rejected :
    ∀ (state : StoreState) (txTenantId : Nat) (claim : LeaseClaim) (status : Nat)
      (body : String),
      txTenantId ≠ claim.slot.tenantId → complete state txTenantId claim status body = none := by
  intro state txTenantId claim status body hTenant
  simp [complete, hTenant]

theorem acquire_state_cases (state : StoreState) (leaseDurationMs : Nat) (nowMs : Int)
    (input : KeyInput) :
    (acquire state leaseDurationMs nowMs input).2 = state ∨
      (acquire state leaseDurationMs nowMs input).2 = (startLease state nowMs input).2 := by
  unfold acquire
  split
  · exact .inr rfl
  · split
    · exact .inl rfl
    · split
      · exact .inr rfl
      · exact .inl rfl
  · split <;> exact .inl rfl

theorem complete_state_cases {state next : StoreState} {txTenantId : Nat} {claim : LeaseClaim}
    {status : Nat} {body : String} {outcome : SettleOutcome}
    (h : complete state txTenantId claim status body = some (outcome, next)) :
    next = state ∨
      next = setEntry state claim.slot (.completed claim.requestHash status body) := by
  unfold complete at h
  split at h
  · cases h
  · split at h <;> cases h
    · exact .inr rfl
    · exact .inl rfl

theorem release_state_cases (state : StoreState) (claim : LeaseClaim) :
    (release state claim).2 = state ∨
      (release state claim).2 = deleteEntry state claim.slot := by
  unfold release
  split
  · exact .inr rfl
  · exact .inl rfl

theorem ops_preserve_other_slots :
    ∀ (state : StoreState) (otherSlot : IdempotencySlotKey),
      (∀ (leaseDurationMs : Nat) (nowMs : Int) (input : KeyInput), otherSlot ≠ input.slot →
        lookupEntry (acquire state leaseDurationMs nowMs input).2 otherSlot =
          lookupEntry state otherSlot) ∧
      (∀ (txTenantId : Nat) (claim : LeaseClaim) (status : Nat) (body : String)
        (outcome : SettleOutcome) (next : StoreState), otherSlot ≠ claim.slot →
        complete state txTenantId claim status body = some (outcome, next) →
          lookupEntry next otherSlot = lookupEntry state otherSlot) ∧
      (∀ claim : LeaseClaim, otherSlot ≠ claim.slot →
        lookupEntry (release state claim).2 otherSlot = lookupEntry state otherSlot) := by
  intro state otherSlot
  refine ⟨?_, ?_, ?_⟩
  · intro leaseDurationMs nowMs input hNe
    rcases acquire_state_cases state leaseDurationMs nowMs input with h | h
    · rw [h]
    · rw [h]
      exact lookupEntry_setEntry_other _ _ _ _ hNe.symm
  · intro txTenantId claim status body outcome next hNe hComplete
    rcases complete_state_cases hComplete with h | h
    · rw [h]
    · rw [h]
      exact lookupEntry_setEntry_other _ _ _ _ hNe.symm
  · intro claim hNe
    rcases release_state_cases state claim with h | h
    · rw [h]
    · rw [h]
      exact lookupEntry_deleteEntry_other _ _ _ hNe.symm

theorem tokensIssued_empty : TokensIssued {} := by
  intro slot requestHash fencingToken leasedAtMs h
  cases h

theorem tokensIssued_startLease (state : StoreState) (nowMs : Int) (input : KeyInput)
    (hIssued : TokensIssued state) : TokensIssued (startLease state nowMs input).2 := by
  intro slot requestHash fencingToken leasedAtMs h
  show fencingToken < state.nextToken + 1
  by_cases hSlot : input.slot = slot
  · subst hSlot
    rw [lookupEntry_startLease_self] at h
    cases h
    exact Nat.lt_succ_self _
  · have hOld : lookupEntry state slot = some (.inProgress requestHash fencingToken leasedAtMs) :=
      (lookupEntry_setEntry_other { state with nextToken := state.nextToken + 1 } input.slot slot
        (.inProgress input.requestHash state.nextToken nowMs) hSlot).symm.trans h
    exact Nat.lt_succ_of_lt (hIssued _ _ _ _ hOld)

theorem tokensIssued_setCompleted (state : StoreState) (target : IdempotencySlotKey)
    (completedHash : String) (status : Nat) (body : String) (hIssued : TokensIssued state) :
    TokensIssued (setEntry state target (.completed completedHash status body)) := by
  intro slot requestHash fencingToken leasedAtMs h
  by_cases hSlot : target = slot
  · subst hSlot
    rw [lookupEntry_setEntry_self] at h
    cases h
  · rw [lookupEntry_setEntry_other _ _ _ _ hSlot] at h
    exact hIssued _ _ _ _ h

theorem tokensIssued_deleteEntry (state : StoreState) (target : IdempotencySlotKey)
    (hIssued : TokensIssued state) : TokensIssued (deleteEntry state target) := by
  intro slot requestHash fencingToken leasedAtMs h
  by_cases hSlot : target = slot
  · subst hSlot
    rw [lookupEntry_deleteEntry_self] at h
    cases h
  · rw [lookupEntry_deleteEntry_other _ _ _ hSlot] at h
    exact hIssued _ _ _ _ h

theorem ops_preserve_tokensIssued :
    ∀ state : StoreState, TokensIssued state →
      (∀ (leaseDurationMs : Nat) (nowMs : Int) (input : KeyInput),
        TokensIssued (acquire state leaseDurationMs nowMs input).2) ∧
      (∀ (txTenantId : Nat) (claim : LeaseClaim) (status : Nat) (body : String)
        (outcome : SettleOutcome) (next : StoreState),
        complete state txTenantId claim status body = some (outcome, next) →
          TokensIssued next) ∧
      (∀ claim : LeaseClaim, TokensIssued (release state claim).2) := by
  intro state hIssued
  refine ⟨?_, ?_, ?_⟩
  · intro leaseDurationMs nowMs input
    rcases acquire_state_cases state leaseDurationMs nowMs input with h | h <;> rw [h]
    · exact hIssued
    · exact tokensIssued_startLease state nowMs input hIssued
  · intro txTenantId claim status body outcome next hComplete
    rcases complete_state_cases hComplete with h | h <;> rw [h]
    · exact hIssued
    · exact tokensIssued_setCompleted state _ _ _ _ hIssued
  · intro claim
    rcases release_state_cases state claim with h | h <;> rw [h]
    · exact hIssued
    · exact tokensIssued_deleteEntry state _ hIssued

end Keel.Idempotency
