namespace Keel.B2bDomain

inductive InvoiceStatus
  | draft
  | pendingApproval
  | issued
  | paid
  | void
  deriving DecidableEq, Repr

inductive ActorRole
  | admin
  | member
  | viewer
  deriving DecidableEq, Repr

structure Actor where
  userId : Nat
  role : ActorRole
  isActiveMember : Bool
  deriving DecidableEq, Repr

inductive InvoiceTransition
  | editDraft
  | submit (lineCount : Nat)
  | approve
  | reject
  | recordPayment
  | voidInvoice
  deriving DecidableEq, Repr

def canWrite (role : ActorRole) : Bool := role == .admin || role == .member

def createDraftForClient (actor : Actor) (clientDeleted : Bool) : Option InvoiceStatus :=
  if actor.isActiveMember && canWrite actor.role && !clientDeleted then some .draft else none

def stepInvoice (actor : Actor) (clientDeleted : Bool) (status : InvoiceStatus)
    (op : InvoiceTransition) : Option InvoiceStatus :=
  if !actor.isActiveMember then none
  else
    match status, op with
    | .draft, .editDraft =>
      if canWrite actor.role && !clientDeleted then some .draft else none
    | .draft, .submit lineCount =>
      if canWrite actor.role && decide (1 ≤ lineCount) && !clientDeleted then
        some .pendingApproval
      else none
    | .pendingApproval, .approve => if actor.role == .admin then some .issued else none
    | .pendingApproval, .reject => if actor.role == .admin then some .draft else none
    | .issued, .recordPayment => if canWrite actor.role then some .paid else none
    | .issued, .voidInvoice => if actor.role == .admin then some .void else none
    | _, _ => none

def runInvoiceTrace (status : InvoiceStatus) :
    List (Actor × Bool × InvoiceTransition) → Option InvoiceStatus
  | [] => some status
  | (actor, clientDeleted, op) :: steps =>
    match stepInvoice actor clientDeleted status op with
    | none => none
    | some next => runInvoiceTrace next steps

def linearMonth (year : Int) (month : Nat) : Int := year * 12 + ((month : Int) - 1)

def yearOfLinearMonth (m : Int) : Int := m.ediv 12

def monthOfLinearMonth (m : Int) : Nat := (m.emod 12).toNat + 1

def buggyJsMonthOfLinearMonth (m : Int) : Int := (m.tmod 12) + 1

def isOverdue (status : InvoiceStatus) (dueEpochDays asOfEpochDays : Int) : Bool :=
  (status == .issued) && decide (dueEpochDays < asOfEpochDays)

def overdueDays (status : InvoiceStatus) (dueEpochDays asOfEpochDays : Int) : Nat :=
  if status == .issued ∧ dueEpochDays < asOfEpochDays then
    (asOfEpochDays - dueEpochDays).toNat
  else 0

structure MemberRecord where
  userId : Nat
  role : ActorRole
  active : Bool
  deriving DecidableEq, Repr

def countActiveAdmins (members : List MemberRecord) : Nat :=
  (members.filter (fun m => m.role == .admin && m.active)).length

def updateMemberChecked (members : List MemberRecord) (targetId : Nat)
    (update : MemberRecord → MemberRecord) : Option (List MemberRecord) :=
  let updated := members.map fun m => if m.userId == targetId then update m else m
  if members.any (fun m => m.userId == targetId) && decide (1 ≤ countActiveAdmins updated) then
    some updated
  else none

def updateMemberRoleChecked (members : List MemberRecord) (_actorId targetId : Nat)
    (newRole : ActorRole) : Option (List MemberRecord) :=
  updateMemberChecked members targetId fun m => { m with role := newRole }

def updateMemberActiveChecked (members : List MemberRecord) (actorId targetId : Nat)
    (newActive : Bool) : Option (List MemberRecord) :=
  if actorId == targetId && !newActive then none
  else updateMemberChecked members targetId fun m => { m with active := newActive }

theorem inactive_member_cannot_create_or_step :
    ∀ (actor : Actor) (clientDeleted : Bool), actor.isActiveMember = false →
      createDraftForClient actor clientDeleted = none ∧
        ∀ (status : InvoiceStatus) (op : InvoiceTransition),
          stepInvoice actor clientDeleted status op = none := by
  intro actor clientDeleted hInactive
  simp [createDraftForClient, stepInvoice, hInactive]

theorem deleted_client_cannot_create_draft :
    ∀ actor : Actor, createDraftForClient actor true = none ∧
      stepInvoice actor true .draft .editDraft = none ∧
        ∀ lineCount : Nat, stepInvoice actor true .draft (.submit lineCount) = none := by
  intro actor
  simp [createDraftForClient, stepInvoice]

theorem viewer_cannot_create_or_step :
    ∀ (actor : Actor) (clientDeleted : Bool), actor.role = .viewer →
      createDraftForClient actor clientDeleted = none ∧
        ∀ (status : InvoiceStatus) (op : InvoiceTransition),
          stepInvoice actor clientDeleted status op = none := by
  intro actor clientDeleted hViewer
  refine ⟨by simp [createDraftForClient, canWrite, hViewer], fun status op => ?_⟩
  cases status <;> cases op <;> simp [stepInvoice, canWrite, hViewer]

theorem member_cannot_approve_reject_or_void :
    ∀ (actor : Actor) (clientDeleted : Bool) (status : InvoiceStatus), actor.role = .member →
      stepInvoice actor clientDeleted status .approve = none ∧
        stepInvoice actor clientDeleted status .reject = none ∧
        stepInvoice actor clientDeleted status .voidInvoice = none := by
  intro actor clientDeleted status hMember
  cases status <;> simp [stepInvoice, hMember]

theorem runInvoiceTrace_of_terminal (status : InvoiceStatus)
    (hTerminal : ∀ (actor : Actor) (clientDeleted : Bool) (op : InvoiceTransition),
      stepInvoice actor clientDeleted status op = none)
    (steps : List (Actor × Bool × InvoiceTransition)) (s : InvoiceStatus)
    (h : runInvoiceTrace status steps = some s) : s = status := by
  cases steps with
  | nil => exact (Option.some.inj h).symm
  | cons step steps =>
    obtain ⟨actor, clientDeleted, op⟩ := step
    simp [runInvoiceTrace, hTerminal] at h

theorem paid_is_terminal_on_trace :
    ∀ (steps : List (Actor × Bool × InvoiceTransition)) (s : InvoiceStatus),
      runInvoiceTrace .paid steps = some s → s = .paid :=
  runInvoiceTrace_of_terminal .paid fun actor _ op => by cases op <;> simp [stepInvoice]

theorem void_is_terminal_on_trace :
    ∀ (steps : List (Actor × Bool × InvoiceTransition)) (s : InvoiceStatus),
      runInvoiceTrace .void steps = some s → s = .void :=
  runInvoiceTrace_of_terminal .void fun actor _ op => by cases op <;> simp [stepInvoice]

theorem step_before_issue (actor : Actor) (clientDeleted : Bool) (status next : InvoiceStatus)
    (op : InvoiceTransition) (hStatus : status = .draft ∨ status = .pendingApproval)
    (hStep : stepInvoice actor clientDeleted status op = some next) :
    (next = .draft ∨ next = .pendingApproval) ∨
      (actor.role = .admin ∧ actor.isActiveMember = true ∧ op = .approve) := by
  rcases hStatus with rfl | rfl <;> cases op <;> simp_all [stepInvoice]

theorem paid_requires_admin_approve (steps : List (Actor × Bool × InvoiceTransition)) :
    ∀ status : InvoiceStatus, status = .draft ∨ status = .pendingApproval →
      runInvoiceTrace status steps = some .paid →
        ∃ step ∈ steps, step.1.role = .admin ∧ step.1.isActiveMember = true ∧
          step.2.2 = .approve := by
  induction steps with
  | nil =>
    intro status hStatus h
    rcases hStatus with rfl | rfl <;> cases h
  | cons step steps ih =>
    obtain ⟨actor, clientDeleted, op⟩ := step
    intro status hStatus h
    unfold runInvoiceTrace at h
    split at h
    · cases h
    · rename_i next hStep
      rcases step_before_issue actor clientDeleted status next op hStatus hStep with hNext | hApprove
      · obtain ⟨found, hMem, hFound⟩ := ih next hNext h
        exact ⟨found, List.mem_cons_of_mem _ hMem, hFound⟩
      · exact ⟨_, List.mem_cons_self, hApprove⟩

theorem paid_from_draft_requires_admin_approve :
    ∀ steps : List (Actor × Bool × InvoiceTransition),
      runInvoiceTrace .draft steps = some .paid →
        ∃ step ∈ steps, step.1.role = .admin ∧ step.1.isActiveMember = true ∧
          step.2.2 = .approve :=
  fun steps => paid_requires_admin_approve steps .draft (.inl rfl)

theorem monthOfLinearMonth_in_range :
    ∀ m : Int, 1 ≤ monthOfLinearMonth m ∧ monthOfLinearMonth m ≤ 12 := by
  intro m
  show 1 ≤ (m % 12).toNat + 1 ∧ (m % 12).toNat + 1 ≤ 12
  omega

theorem linearMonth_roundtrip :
    ∀ (year : Int) (month : Nat), 1 ≤ month ∧ month ≤ 12 →
      yearOfLinearMonth (linearMonth year month) = year ∧
        monthOfLinearMonth (linearMonth year month) = month := by
  intro year month hMonth
  show (year * 12 + ((month : Int) - 1)) / 12 = year ∧
    ((year * 12 + ((month : Int) - 1)) % 12).toNat + 1 = month
  omega

theorem tmod_negative_month_bug_witness :
    buggyJsMonthOfLinearMonth (linearMonth 0 3 - 4) < 1 ∧
      monthOfLinearMonth (linearMonth 0 3 - 4) = 11 ∧
      yearOfLinearMonth (linearMonth 0 3 - 4) = -1 := by
  decide

theorem isOverdue_iff_overdueDays_pos :
    ∀ (status : InvoiceStatus) (dueEpochDays asOfEpochDays : Int),
      isOverdue status dueEpochDays asOfEpochDays = true ↔
        1 ≤ overdueDays status dueEpochDays asOfEpochDays := by
  intro status dueEpochDays asOfEpochDays
  rw [isOverdue, Bool.and_eq_true, decide_eq_true_eq, overdueDays]
  split
  · rename_i h
    exact ⟨fun _ => by omega, fun _ => h⟩
  · rename_i h
    exact ⟨fun hOverdue => absurd hOverdue h, fun hDays => absurd hDays (by decide)⟩

theorem updateMemberChecked_preserves_active_admin (members updated : List MemberRecord)
    (targetId : Nat) (update : MemberRecord → MemberRecord)
    (h : updateMemberChecked members targetId update = some updated) :
    1 ≤ countActiveAdmins updated := by
  simp only [updateMemberChecked] at h
  split at h
  · rename_i hGuard
    cases h
    exact of_decide_eq_true (Bool.and_eq_true_iff.mp hGuard).2
  · cases h

theorem updateMemberRoleChecked_preserves_active_admin :
    ∀ (members updated : List MemberRecord) (actorId targetId : Nat) (newRole : ActorRole),
      updateMemberRoleChecked members actorId targetId newRole = some updated →
        1 ≤ countActiveAdmins updated :=
  fun members updated _ targetId _ h =>
    updateMemberChecked_preserves_active_admin members updated targetId _ h

theorem updateMemberActiveChecked_preserves_active_admin :
    ∀ (members updated : List MemberRecord) (actorId targetId : Nat) (newActive : Bool),
      updateMemberActiveChecked members actorId targetId newActive = some updated →
        1 ≤ countActiveAdmins updated := by
  intro members updated actorId targetId newActive h
  unfold updateMemberActiveChecked at h
  split at h
  · cases h
  · exact updateMemberChecked_preserves_active_admin members updated targetId _ h

theorem updateMemberActiveChecked_rejects_self_deactivation :
    ∀ (members : List MemberRecord) (actorId : Nat),
      updateMemberActiveChecked members actorId actorId false = none := by
  intro members actorId
  simp [updateMemberActiveChecked]

end Keel.B2bDomain
