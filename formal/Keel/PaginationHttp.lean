namespace Keel.PaginationHttp

def DEFAULT_PAGE_LIMIT : Nat := 20

def MAX_PAGE_LIMIT : Nat := 100

def MAX_SAFE_INT : Nat := 9007199254740991

def MAX_PAGE_NUMBER : Nat := MAX_SAFE_INT / MAX_PAGE_LIMIT

def parsePaginationQueryValues (page limit : Int) : Option (Nat × Nat) :=
  if 1 ≤ page ∧ page ≤ (MAX_PAGE_NUMBER : Int) ∧ 1 ≤ limit ∧ limit ≤ (MAX_PAGE_LIMIT : Int) then
    some (page.toNat, limit.toNat)
  else none

def paginationOffset (page limit : Nat) : Nat := (page - 1) * limit

def totalPages (total limit : Nat) : Nat :=
  if total == 0 then 0 else (total + limit - 1) / limit

def slicePage {α : Type} (items : List α) (page limit : Nat) : List α :=
  (items.drop ((page - 1) * limit)).take limit

def isControlCodePoint (code : Nat) : Bool := decide (code ≤ 0x1f ∨ code = 0x7f)

def hasNonCanonicalPercent : List Char → Bool
  | [] => false
  | c :: rest => (c == '%' && !['2', '5'].isPrefixOf rest) || hasNonCanonicalPercent rest

def isCanonicalRequestPath (path : String) : Bool :=
  !hasNonCanonicalPercent path.toList &&
    !(path.toList.any (fun c => isControlCodePoint c.toNat))

inductive AppErrorKind
  | invalidArgument
  | failedPrecondition
  | unauthenticated
  | permissionDenied
  | notFound
  | alreadyExists
  | stateConflict
  | aborted
  | internal
  | unavailable
  deriving DecidableEq, Repr

def httpErrorStatus : AppErrorKind → Nat
  | .invalidArgument => 400
  | .failedPrecondition => 400
  | .unauthenticated => 401
  | .permissionDenied => 403
  | .notFound => 404
  | .alreadyExists => 409
  | .stateConflict => 409
  | .aborted => 409
  | .internal => 500
  | .unavailable => 503

def httpErrorRetryable : AppErrorKind → Bool
  | .aborted => true
  | .unavailable => true
  | _ => false

def masksErrorMessage : AppErrorKind → Bool
  | .internal => true
  | _ => false

def evaluateProtectedRouteGate (pathCanonical : Bool) (routeMatched : Bool)
    (allowedRoles : List String) (callerRole : Option String) (inputValid : Bool)
    (handlerOutcome : Except AppErrorKind Nat) : Except Nat Nat :=
  if !pathCanonical then .error (httpErrorStatus .invalidArgument)
  else if !routeMatched then .error (httpErrorStatus .notFound)
  else
    match callerRole with
    | none => .error (httpErrorStatus .unauthenticated)
    | some role =>
      if !allowedRoles.contains role then .error (httpErrorStatus .permissionDenied)
      else if !inputValid then .error (httpErrorStatus .invalidArgument)
      else
        match handlerOutcome with
        | .ok status => .ok status
        | .error kind => .error (httpErrorStatus kind)

theorem paginationOffset_safe_bound :
    ∀ page limit : Nat, 1 ≤ page ∧ page ≤ MAX_PAGE_NUMBER ∧ 1 ≤ limit ∧ limit ≤ MAX_PAGE_LIMIT →
      paginationOffset page limit ≤ MAX_SAFE_INT := by
  intro page limit ⟨_, hPage, _, hLimit⟩
  exact Nat.le_trans (Nat.mul_le_mul (Nat.le_trans (Nat.sub_le page 1) hPage) hLimit)
    (Nat.div_mul_le_self MAX_SAFE_INT MAX_PAGE_LIMIT)

theorem totalPages_cover_bound :
    ∀ total limit : Nat, 1 ≤ limit → 0 < total →
      (totalPages total limit - 1) * limit < total ∧
        total ≤ totalPages total limit * limit := by
  intro total limit hLimit hTotal
  have hPages : totalPages total limit = (total + limit - 1) / limit := by
    simp [totalPages, Nat.ne_of_gt hTotal]
  have hDiv := Nat.div_add_mod (total + limit - 1) limit
  have hMod := Nat.mod_lt (total + limit - 1) hLimit
  rw [hPages, Nat.sub_mul, Nat.one_mul]
  rw [Nat.mul_comm] at hDiv
  omega

theorem totalPages_zero_iff :
    ∀ total limit : Nat, 1 ≤ limit → (totalPages total limit = 0 ↔ total = 0) := by
  intro total limit hLimit
  constructor
  · intro hZero
    apply Nat.eq_zero_of_not_pos
    intro hTotal
    have hCover := (totalPages_cover_bound total limit hLimit hTotal).2
    rw [hZero, Nat.zero_mul] at hCover
    exact Nat.not_le.mpr hTotal hCover
  · intro hTotal
    simp [totalPages, hTotal]

theorem total_le_totalPages_mul (total limit : Nat) (hLimit : 1 ≤ limit) :
    total ≤ totalPages total limit * limit := by
  rcases Nat.eq_zero_or_pos total with hZero | hPos
  · rw [hZero]
    exact Nat.zero_le _
  · exact (totalPages_cover_bound total limit hLimit hPos).2

theorem slicePage_length_le_limit :
    ∀ {α : Type} (items : List α) (page limit : Nat),
      (slicePage items page limit).length ≤ limit := by
  intro α items page limit
  exact List.length_take_le _ _

theorem slicePage_out_of_range_nil :
    ∀ {α : Type} (items : List α) (page limit : Nat), 1 ≤ limit → 1 ≤ page →
      totalPages items.length limit < page → slicePage items page limit = [] := by
  intro α items page limit hLimit _ hPage
  have hOffset : items.length ≤ (page - 1) * limit :=
    Nat.le_trans (total_le_totalPages_mul items.length limit hLimit)
      (Nat.mul_le_mul_right limit (Nat.le_sub_one_of_lt hPage))
  simp [slicePage, List.drop_eq_nil_of_le hOffset]

theorem flatMap_slicePage_eq_take {α : Type} (items : List α) (limit pages : Nat) :
    (List.range pages).flatMap (fun i => slicePage items (i + 1) limit) =
      items.take (pages * limit) := by
  induction pages with
  | zero => simp
  | succ pages ih =>
    rw [List.range_succ, List.flatMap_append, ih, Nat.succ_mul, List.take_add]
    simp [slicePage]

theorem slicePage_partition_complete :
    ∀ {α : Type} (items : List α) (limit : Nat), 1 ≤ limit →
      (List.range (totalPages items.length limit)).flatMap
        (fun i => slicePage items (i + 1) limit) = items := by
  intro α items limit hLimit
  rw [flatMap_slicePage_eq_take]
  exact List.take_of_length_le (total_le_totalPages_mul items.length limit hLimit)

theorem canonicalPath_no_control_chars :
    ∀ path : String, isCanonicalRequestPath path = true →
      ∀ c ∈ path.toList, ¬(c.toNat ≤ 0x1f ∨ c.toNat = 0x7f) := by
  intro path hCanonical c hMem hControl
  have hAny : path.toList.any (fun c => isControlCodePoint c.toNat) = true :=
    List.any_eq_true.mpr ⟨c, hMem, decide_eq_true hControl⟩
  simp [isCanonicalRequestPath, hAny] at hCanonical

theorem hasNonCanonicalPercent_iff :
    ∀ chars : List Char, hasNonCanonicalPercent chars = true ↔
      ∃ before after : List Char, chars = before ++ '%' :: after ∧ ¬['2', '5'] <+: after := by
  intro chars
  induction chars with
  | nil => simp [hasNonCanonicalPercent]
  | cons c rest ih =>
    rw [hasNonCanonicalPercent, Bool.or_eq_true, ih]
    constructor
    · rintro (hHead | ⟨before, after, hRest, hAfter⟩)
      · rw [Bool.and_eq_true, Bool.not_eq_true'] at hHead
        refine ⟨[], rest, by rw [eq_of_beq hHead.1]; rfl, fun hPrefix => ?_⟩
        rw [List.isPrefixOf_iff_prefix.mpr hPrefix] at hHead
        cases hHead.2
      · exact ⟨c :: before, after, by rw [hRest]; rfl, hAfter⟩
    · rintro ⟨before, after, hChars, hAfter⟩
      cases before with
      | nil =>
        cases hChars
        refine .inl ?_
        rw [Bool.and_eq_true, Bool.not_eq_true']
        exact ⟨rfl, Bool.eq_false_iff.mpr fun h => hAfter (List.isPrefixOf_iff_prefix.mp h)⟩
      | cons head before =>
        cases hChars
        exact .inr ⟨before, after, rfl, hAfter⟩

theorem canonicalPath_rejects_encoded_slash :
    ∀ before after : String,
      isCanonicalRequestPath (before ++ "%2f" ++ after) = false ∧
        isCanonicalRequestPath (before ++ "%2F" ++ after) = false := by
  intro before after
  have hLower : hasNonCanonicalPercent (before ++ "%2f" ++ after).toList = true :=
    (hasNonCanonicalPercent_iff _).mpr
      ⟨before.toList, '2' :: 'f' :: after.toList, by simp, by simp⟩
  have hUpper : hasNonCanonicalPercent (before ++ "%2F" ++ after).toList = true :=
    (hasNonCanonicalPercent_iff _).mpr
      ⟨before.toList, '2' :: 'F' :: after.toList, by simp, by simp⟩
  exact ⟨by simp only [isCanonicalRequestPath, hLower, Bool.not_true, Bool.false_and],
    by simp only [isCanonicalRequestPath, hUpper, Bool.not_true, Bool.false_and]⟩

theorem canonicalPath_escaped_percent_examples :
    isCanonicalRequestPath "/api/items/%25foo" = true ∧
      isCanonicalRequestPath "/api/items/100%" = false ∧
      isCanonicalRequestPath "/api/items/%2" = false := by
  decide

theorem unauthenticated_never_leaks_validation_or_handler :
    ∀ (allowedRoles : List String) (inputValid : Bool)
      (handlerOutcome : Except AppErrorKind Nat),
      evaluateProtectedRouteGate true true allowedRoles none inputValid handlerOutcome =
        .error 401 := by
  intro allowedRoles inputValid handlerOutcome
  rfl

theorem unauthorized_never_leaks_validation_or_handler :
    ∀ (allowedRoles : List String) (role : String) (inputValid : Bool)
      (handlerOutcome : Except AppErrorKind Nat),
      allowedRoles.contains role = false →
        evaluateProtectedRouteGate true true allowedRoles (some role) inputValid handlerOutcome =
          .error 403 := by
  intro allowedRoles role inputValid handlerOutcome hRole
  simp only [evaluateProtectedRouteGate, hRole]
  rfl

theorem invalid_input_never_executes_handler :
    ∀ (allowedRoles : List String) (role : String) (handlerOutcome : Except AppErrorKind Nat),
      allowedRoles.contains role = true →
        evaluateProtectedRouteGate true true allowedRoles (some role) false handlerOutcome =
          .error 400 := by
  intro allowedRoles role handlerOutcome hRole
  simp only [evaluateProtectedRouteGate, hRole]
  rfl

theorem httpError_retryable_iff :
    ∀ kind : AppErrorKind,
      httpErrorRetryable kind = true ↔ kind = .aborted ∨ kind = .unavailable := by
  intro kind
  cases kind <;> decide

end Keel.PaginationHttp
