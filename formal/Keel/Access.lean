namespace Keel.Access

inductive OpenApiAccess
  | publicAccess
  | roles (rs : List String)
  deriving DecidableEq, Repr

def insertSortedUnique (x : String) : List String → List String
  | [] => [x]
  | y :: ys =>
    if x < y then x :: y :: ys
    else if x = y then y :: ys
    else y :: insertSortedUnique x ys

def normalizeRoles (rs : List String) : List String :=
  rs.foldr insertSortedUnique []

def openApiEffectiveRoles (a : OpenApiAccess) : List String :=
  match a with
  | .publicAccess => []
  | .roles rs => normalizeRoles rs

def hasRoleAccessDrift (oa : OpenApiAccess) (featureMapRoles : List String) : Bool :=
  openApiEffectiveRoles oa != normalizeRoles featureMapRoles

def isValidOpenApiAccess (oa : OpenApiAccess) : Bool :=
  match oa with
  | .publicAccess => true
  | .roles rs => !rs.isEmpty && rs.all (fun r => r != "")

inductive OpenApiAccessCheckResult
  | ok
  | roleMismatch
  | invalidAccess
  deriving DecidableEq, Repr

def checkOpenApiAccess (oa : OpenApiAccess) (featureMapRoles : List String) :
    OpenApiAccessCheckResult :=
  if !isValidOpenApiAccess oa then .invalidAccess
  else if hasRoleAccessDrift oa featureMapRoles then .roleMismatch
  else .ok

structure ScopedRow where
  id : Nat
  tenantId : Nat
  version : Nat
  deleted : Bool
  payload : Nat
  deriving DecidableEq, Repr

inductive ScopedOp
  | insert (id : Nat) (payload : Nat)
  | updateOptimistic (id : Nat) (expectedVersion : Nat) (newPayload : Nat)
  | softDelete (id : Nat) (expectedVersion : Nat)
  deriving DecidableEq, Repr

def scopedReadVisible (actorTenant : Nat) (rows : List ScopedRow) : List ScopedRow :=
  rows.filter fun r => (r.tenantId == actorTenant) && (!r.deleted)

def applyScopedOp (actorTenant : Nat) (op : ScopedOp) (rows : List ScopedRow) : List ScopedRow :=
  match op with
  | .insert id payload =>
    { id := id, tenantId := actorTenant, version := 1, deleted := false, payload := payload } ::
      rows
  | .updateOptimistic id expectedVersion newPayload =>
    rows.map fun r =>
      if r.id == id && r.tenantId == actorTenant && !r.deleted && r.version == expectedVersion then
        { r with version := r.version + 1, payload := newPayload }
      else r
  | .softDelete id expectedVersion =>
    rows.map fun r =>
      if r.id == id && r.tenantId == actorTenant && !r.deleted && r.version == expectedVersion then
        { r with version := r.version + 1, deleted := true }
      else r

def applyScopedOps (actorTenant : Nat) (ops : List ScopedOp) (rows : List ScopedRow) :
    List ScopedRow :=
  ops.foldl (fun acc op => applyScopedOp actorTenant op acc) rows

theorem mem_insertSortedUnique_iff (x r : String) (ys : List String) :
    r ∈ insertSortedUnique x ys ↔ r = x ∨ r ∈ ys := by
  induction ys with
  | nil => simp [insertSortedUnique]
  | cons y ys ih =>
    unfold insertSortedUnique
    split
    · simp
    · split
      · rename_i hEq
        subst hEq
        simp
      · simp only [List.mem_cons, ih]
        constructor
        · rintro (h | h | h)
          · exact .inr (.inl h)
          · exact .inl h
          · exact .inr (.inr h)
        · rintro (h | h | h)
          · exact .inr (.inl h)
          · exact .inl h
          · exact .inr (.inr h)

theorem mem_normalizeRoles_iff :
    ∀ (rs : List String) (r : String), r ∈ normalizeRoles rs ↔ r ∈ rs := by
  intro rs r
  induction rs with
  | nil => rfl
  | cons x xs ih =>
    have hStep : normalizeRoles (x :: xs) = insertSortedUnique x (normalizeRoles xs) := rfl
    rw [hStep, mem_insertSortedUnique_iff, ih, List.mem_cons]

theorem lt_of_not_lt_of_ne {a b : String} (hLt : ¬a < b) (hNe : a ≠ b) : b < a := by
  apply Decidable.byContradiction
  intro h
  exact hNe (String.le_antisymm (String.not_lt.mp h) (String.not_lt.mp hLt))

theorem insertSortedUnique_sorted (x : String) (ys : List String)
    (h : ys.Pairwise (· < ·)) : (insertSortedUnique x ys).Pairwise (· < ·) := by
  induction ys with
  | nil => simp [insertSortedUnique]
  | cons y ys ih =>
    obtain ⟨hHead, hTail⟩ := List.pairwise_cons.mp h
    unfold insertSortedUnique
    split
    · rename_i hLt
      refine List.pairwise_cons.mpr ⟨fun z hz => ?_, h⟩
      rcases List.mem_cons.mp hz with rfl | hz
      · exact hLt
      · exact String.lt_trans hLt (hHead z hz)
    · rename_i hNotLt
      split
      · exact h
      · rename_i hNe
        refine List.pairwise_cons.mpr ⟨fun z hz => ?_, ih hTail⟩
        rcases (mem_insertSortedUnique_iff x z ys).mp hz with rfl | hz
        · exact lt_of_not_lt_of_ne hNotLt hNe
        · exact hHead z hz

theorem normalizeRoles_sorted (rs : List String) : (normalizeRoles rs).Pairwise (· < ·) := by
  induction rs with
  | nil => exact List.Pairwise.nil
  | cons x xs ih => exact insertSortedUnique_sorted x _ ih

theorem head_eq_of_sorted_of_same_mem {x y : String} {xs ys : List String}
    (hx : ∀ z ∈ xs, x < z) (hy : ∀ z ∈ ys, y < z)
    (h : ∀ r : String, r ∈ x :: xs ↔ r ∈ y :: ys) : x = y := by
  rcases List.mem_cons.mp ((h x).mp List.mem_cons_self) with hEq | hxMem
  · exact hEq
  · rcases List.mem_cons.mp ((h y).mpr List.mem_cons_self) with hEq | hyMem
    · exact hEq.symm
    · exact absurd (hx y hyMem) (String.lt_asymm (hy x hxMem))

theorem mem_tail_of_same_mem {x : String} {xs ys : List String} (hx : ∀ z ∈ xs, x < z)
    (h : ∀ r : String, r ∈ x :: xs ↔ r ∈ x :: ys) (r : String) (hr : r ∈ xs) : r ∈ ys := by
  rcases List.mem_cons.mp ((h r).mp (List.mem_cons_of_mem _ hr)) with rfl | hMem
  · exact absurd (hx r hr) (String.lt_irrefl r)
  · exact hMem

theorem sorted_ext (xs : List String) :
    ∀ ys : List String, xs.Pairwise (· < ·) → ys.Pairwise (· < ·) →
      (∀ r : String, r ∈ xs ↔ r ∈ ys) → xs = ys := by
  induction xs with
  | nil =>
    intro ys _ _ h
    exact (List.eq_nil_iff_forall_not_mem.mpr fun r hr => List.not_mem_nil ((h r).mpr hr)).symm
  | cons x xs ih =>
    intro ys hxs hys h
    cases ys with
    | nil => exact absurd ((h x).mp List.mem_cons_self) List.not_mem_nil
    | cons y ys =>
      obtain ⟨hxHead, hxTail⟩ := List.pairwise_cons.mp hxs
      obtain ⟨hyHead, hyTail⟩ := List.pairwise_cons.mp hys
      have hEq := head_eq_of_sorted_of_same_mem hxHead hyHead h
      subst hEq
      rw [ih ys hxTail hyTail fun r =>
        ⟨mem_tail_of_same_mem hxHead h r, mem_tail_of_same_mem hyHead (fun z => (h z).symm) r⟩]

theorem normalizeRoles_eq_iff (xs ys : List String) :
    normalizeRoles xs = normalizeRoles ys ↔ ∀ r : String, r ∈ xs ↔ r ∈ ys := by
  constructor
  · intro h r
    rw [← mem_normalizeRoles_iff xs r, h, mem_normalizeRoles_iff]
  · intro h
    apply sorted_ext _ _ (normalizeRoles_sorted xs) (normalizeRoles_sorted ys)
    intro r
    rw [mem_normalizeRoles_iff, mem_normalizeRoles_iff]
    exact h r

theorem normalizeRoles_idempotent :
    ∀ rs : List String, normalizeRoles (normalizeRoles rs) = normalizeRoles rs :=
  fun rs => (normalizeRoles_eq_iff _ _).mpr (mem_normalizeRoles_iff rs)

theorem normalizeRoles_openApiEffectiveRoles (oa : OpenApiAccess) :
    normalizeRoles (openApiEffectiveRoles oa) = openApiEffectiveRoles oa := by
  cases oa with
  | publicAccess => rfl
  | roles rs => exact normalizeRoles_idempotent rs

theorem no_drift_iff_same_roles :
    ∀ (oa : OpenApiAccess) (fm : List String),
      hasRoleAccessDrift oa fm = false ↔
        (∀ r : String, r ∈ openApiEffectiveRoles oa ↔ r ∈ fm) := by
  intro oa fm
  rw [hasRoleAccessDrift, bne_eq_false_iff_eq, ← normalizeRoles_openApiEffectiveRoles oa,
    normalizeRoles_eq_iff, normalizeRoles_openApiEffectiveRoles]

theorem public_drifts_on_nonempty_roles :
    ∀ fm : List String, fm ≠ [] → hasRoleAccessDrift .publicAccess fm = true := by
  intro fm hNonempty
  apply Bool.of_not_eq_false
  intro hNoDrift
  have hSame := (no_drift_iff_same_roles .publicAccess fm).mp hNoDrift
  exact hNonempty
    (List.eq_nil_iff_forall_not_mem.mpr fun r hr => List.not_mem_nil ((hSame r).mpr hr))

theorem checkOpenApiAccess_ok_iff :
    ∀ (oa : OpenApiAccess) (fm : List String),
      checkOpenApiAccess oa fm = .ok ↔
        (isValidOpenApiAccess oa = true ∧ ∀ r : String, r ∈ openApiEffectiveRoles oa ↔ r ∈ fm) := by
  intro oa fm
  rw [← no_drift_iff_same_roles, checkOpenApiAccess]
  cases isValidOpenApiAccess oa <;> cases hasRoleAccessDrift oa fm <;> simp

theorem checkOpenApiAccess_invalid_of_empty_or_blank :
    ∀ (rs fm : List String), (rs = [] ∨ "" ∈ rs) →
      checkOpenApiAccess (.roles rs) fm = .invalidAccess := by
  intro rs fm h
  have hInvalid : isValidOpenApiAccess (.roles rs) = false := by
    rcases h with rfl | hBlank
    · rfl
    · have hAll : rs.all (fun r => r != "") = false :=
        List.all_eq_false.mpr ⟨"", hBlank, by simp⟩
      rw [isValidOpenApiAccess, hAll, Bool.and_false]
  simp [checkOpenApiAccess, hInvalid]

theorem scopedReadVisible_only_own_active :
    ∀ (actorTenant : Nat) (rows : List ScopedRow) (r : ScopedRow),
      r ∈ scopedReadVisible actorTenant rows → r.tenantId = actorTenant ∧ r.deleted = false := by
  intro actorTenant rows r h
  have hVisible := (List.mem_filter.mp h).2
  simpa using hVisible

theorem scopedReadVisible_excludes_soft_deleted :
    ∀ (actorTenant id expectedVersion : Nat) (rows : List ScopedRow) (r : ScopedRow),
      (∀ row ∈ rows, row.tenantId = actorTenant → row.deleted = false → row.id = id →
        row.version = expectedVersion) →
      r ∈ scopedReadVisible actorTenant
        (applyScopedOp actorTenant (.softDelete id expectedVersion) rows) →
        r.id ≠ id := by
  intro actorTenant id expectedVersion rows r hVersion h hId
  obtain ⟨hTenant, hActive⟩ := scopedReadVisible_only_own_active _ _ _ h
  obtain ⟨row, hMem, hRow⟩ := List.mem_map.mp (List.mem_filter.mp h).1
  split at hRow
  · subst hRow
    cases hActive
  · rename_i hNotTarget
    subst hRow
    simp [hId, hTenant, hActive, hVersion row hMem hTenant hActive hId] at hNotTarget

theorem filter_map_of_untouched (tenant : Nat) (f : ScopedRow → ScopedRow)
    (rows : List ScopedRow) (hTenant : ∀ r, (f r).tenantId = r.tenantId)
    (hUntouched : ∀ r, r.tenantId = tenant → f r = r) :
    (rows.map f).filter (fun r => r.tenantId == tenant) =
      rows.filter (fun r => r.tenantId == tenant) := by
  induction rows with
  | nil => rfl
  | cons row rows ih =>
    simp only [List.map_cons, List.filter_cons, hTenant, ih]
    split
    · rename_i hMatch
      rw [hUntouched row (eq_of_beq hMatch)]
    · rfl

theorem applyScopedOp_preserves_other_tenants (tA tB : Nat) (op : ScopedOp)
    (rows : List ScopedRow) (hNe : tA ≠ tB) :
    (applyScopedOp tA op rows).filter (fun r => r.tenantId == tB) =
      rows.filter (fun r => r.tenantId == tB) := by
  cases op with
  | insert id payload => simp [applyScopedOp, hNe]
  | updateOptimistic id expectedVersion newPayload =>
    apply filter_map_of_untouched
    · intro r
      split <;> rfl
    · intro r hTenant
      simp [hTenant, hNe.symm]
  | softDelete id expectedVersion =>
    apply filter_map_of_untouched
    · intro r
      split <;> rfl
    · intro r hTenant
      simp [hTenant, hNe.symm]

theorem applyScopedOps_preserves_other_tenants :
    ∀ (tA tB : Nat) (ops : List ScopedOp) (rows : List ScopedRow), tA ≠ tB →
      (applyScopedOps tA ops rows).filter (fun r => r.tenantId == tB) =
        rows.filter (fun r => r.tenantId == tB) := by
  intro tA tB ops rows hNe
  induction ops generalizing rows with
  | nil => rfl
  | cons op ops ih =>
    exact (ih (applyScopedOp tA op rows)).trans
      (applyScopedOp_preserves_other_tenants tA tB op rows hNe)

theorem optimistic_lock_prevents_stale_second_update :
    ∀ (actorTenant id v p p₁ p₂ : Nat),
      let row0 : ScopedRow :=
        { id := id, tenantId := actorTenant, version := v, deleted := false, payload := p }
      applyScopedOps actorTenant [.updateOptimistic id v p₁, .updateOptimistic id v p₂] [row0] =
        [{ id := id, tenantId := actorTenant, version := v + 1, deleted := false,
           payload := p₁ }] := by
  intro actorTenant id v p p₁ p₂ row0
  simp [applyScopedOps, applyScopedOp, row0]

theorem stale_softDelete_rejected_after_update :
    ∀ (actorTenant id v p p₁ : Nat),
      let row0 : ScopedRow :=
        { id := id, tenantId := actorTenant, version := v, deleted := false, payload := p }
      applyScopedOps actorTenant [.updateOptimistic id v p₁, .softDelete id v] [row0] =
        [{ id := id, tenantId := actorTenant, version := v + 1, deleted := false,
           payload := p₁ }] := by
  intro actorTenant id v p p₁ row0
  simp [applyScopedOps, applyScopedOp, row0]

theorem soft_deleted_row_rejects_update :
    ∀ (actorTenant id v vNext p p₁ : Nat),
      let row0 : ScopedRow :=
        { id := id, tenantId := actorTenant, version := v, deleted := false, payload := p }
      applyScopedOps actorTenant [.softDelete id v, .updateOptimistic id vNext p₁] [row0] =
        [{ id := id, tenantId := actorTenant, version := v + 1, deleted := true,
           payload := p }] := by
  intro actorTenant id v vNext p p₁ row0
  simp [applyScopedOps, applyScopedOp, row0]

end Keel.Access
