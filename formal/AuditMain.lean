import Lean
import Lean.Util.CollectAxioms

open Lean

namespace KeelAudit

def approvedAxioms : List Name :=
  [``propext, ``Classical.choice, ``Quot.sound]

def requiredTheorems : List Name :=
  [
    `Keel.formalSchemaVersion_pos,
    `Keel.Money.parseMoney_isSome_iff,
    `Keel.Money.parseMoney_val,
    `Keel.Money.moneyFromUnitPrice_eq_parseMoney,
    `Keel.Money.addMoney_comm,
    `Keel.Money.addMoney_zero_left,
    `Keel.Money.addMoney_zero_right,
    `Keel.Money.lineAmount_eq_multiplyMoney,
    `Keel.Money.lineAmount_bounds,
    `Keel.Money.mulDivTrunc_neg_amount,
    `Keel.Money.mulDivTrunc_neg_factor,
    `Keel.Money.mulDivTrunc_abs_le_exact,
    `Keel.Money.mulDivTrunc_error_lt_unit,
    `Keel.Money.sumMoney_val_of_some,
    `Keel.Tax.calcTax_neg_subtotal_none,
    `Keel.Tax.calcTax_zero_rate,
    `Keel.Tax.calcTax_zero_subtotal,
    `Keel.Tax.calcTax_nonneg,
    `Keel.Tax.calcTax_never_exceeds_exact,
    `Keel.Tax.calcTax_error_lt_one_yen,
    `Keel.Tax.calcTax_monotone_subtotal,
    `Keel.Tax.calcTax_monotone_rate,
    `Keel.Tax.calcTotalWithTax_breakdown,
    `Keel.Tax.invoice_818_lines_safe,
    `Keel.Tax.invoice_819_max_lines_overflows,
    `Keel.QaVerdict.not_passed_when_failed_outcome,
    `Keel.QaVerdict.not_passed_when_pending,
    `Keel.QaVerdict.not_passed_when_coverage_unavailable,
    `Keel.QaVerdict.not_passed_when_untested,
    `Keel.QaVerdict.not_passed_when_total_zero,
    `Keel.QaVerdict.not_passed_when_unreadable,
    `Keel.QaVerdict.passed_iff,
    `Keel.QaVerdict.guard_violation_iff,
    `Keel.QaVerdict.allowAutoMerge_sound,
    `Keel.Access.mem_normalizeRoles_iff,
    `Keel.Access.normalizeRoles_idempotent,
    `Keel.Access.no_drift_iff_same_roles,
    `Keel.Access.public_drifts_on_nonempty_roles,
    `Keel.Access.checkOpenApiAccess_ok_iff,
    `Keel.Access.checkOpenApiAccess_invalid_of_empty_or_blank,
    `Keel.Access.scopedReadVisible_only_own_active,
    `Keel.Access.scopedReadVisible_excludes_soft_deleted,
    `Keel.Access.applyScopedOps_preserves_other_tenants,
    `Keel.Access.optimistic_lock_prevents_stale_second_update,
    `Keel.Access.stale_softDelete_rejected_after_update,
    `Keel.Access.soft_deleted_row_rejects_update,
    `Keel.Idempotency.acquire_empty_acquires,
    `Keel.Idempotency.acquire_payload_mismatch_conflicts,
    `Keel.Idempotency.acquire_active_lease_blocks,
    `Keel.Idempotency.acquire_expired_lease_issues_fresh_token,
    `Keel.Idempotency.stale_token_complete_rejected_after_takeover,
    `Keel.Idempotency.stale_token_release_rejected_after_takeover,
    `Keel.Idempotency.completed_entry_always_replays_same_hash,
    `Keel.Idempotency.completed_entry_immutable_on_complete,
    `Keel.Idempotency.completed_entry_immutable_on_release,
    `Keel.Idempotency.complete_cross_tenant_tx_rejected,
    `Keel.Idempotency.ops_preserve_other_slots,
    `Keel.Idempotency.tokensIssued_empty,
    `Keel.Idempotency.ops_preserve_tokensIssued,
    `Keel.PaginationHttp.paginationOffset_safe_bound,
    `Keel.PaginationHttp.totalPages_zero_iff,
    `Keel.PaginationHttp.totalPages_cover_bound,
    `Keel.PaginationHttp.slicePage_length_le_limit,
    `Keel.PaginationHttp.slicePage_out_of_range_nil,
    `Keel.PaginationHttp.slicePage_partition_complete,
    `Keel.PaginationHttp.canonicalPath_no_control_chars,
    `Keel.PaginationHttp.hasNonCanonicalPercent_iff,
    `Keel.PaginationHttp.canonicalPath_rejects_encoded_slash,
    `Keel.PaginationHttp.canonicalPath_escaped_percent_examples,
    `Keel.PaginationHttp.unauthenticated_never_leaks_validation_or_handler,
    `Keel.PaginationHttp.unauthorized_never_leaks_validation_or_handler,
    `Keel.PaginationHttp.invalid_input_never_executes_handler,
    `Keel.PaginationHttp.httpError_retryable_iff,
    `Keel.B2bDomain.inactive_member_cannot_create_or_step,
    `Keel.B2bDomain.deleted_client_cannot_create_draft,
    `Keel.B2bDomain.viewer_cannot_create_or_step,
    `Keel.B2bDomain.member_cannot_approve_reject_or_void,
    `Keel.B2bDomain.paid_is_terminal_on_trace,
    `Keel.B2bDomain.void_is_terminal_on_trace,
    `Keel.B2bDomain.paid_from_draft_requires_admin_approve,
    `Keel.B2bDomain.monthOfLinearMonth_in_range,
    `Keel.B2bDomain.linearMonth_roundtrip,
    `Keel.B2bDomain.tmod_negative_month_bug_witness,
    `Keel.B2bDomain.isOverdue_iff_overdueDays_pos,
    `Keel.B2bDomain.updateMemberRoleChecked_preserves_active_admin,
    `Keel.B2bDomain.updateMemberActiveChecked_preserves_active_admin,
    `Keel.B2bDomain.updateMemberActiveChecked_rejects_self_deactivation
  ]

def isKeelModule (modName : Name) : Bool :=
  modName == `Keel || modName.getRoot == `Keel

def isCompilerAuxDecl (env : Environment) (name : Name) : Bool :=
  Lean.isAuxRecursor env name || Lean.isNoConfusion env name

structure AuditEnvM (α : Type) where
  run : Environment → α

instance : Monad AuditEnvM where
  pure a := ⟨fun _ => a⟩
  bind m f := ⟨fun env => (f (m.run env)).run env⟩

instance : MonadEnv AuditEnvM where
  getEnv := ⟨fun env => env⟩
  modifyEnv _ := ⟨fun _ => ()⟩

def collectDeclAxioms (env : Environment) (declName : Name) : Array Name :=
  (Lean.collectAxioms (m := AuditEnvM) declName).run env

structure AxiomViolation where
  decl : String
  axiomName : String
  deriving BEq, Ord

structure ForbiddenDeclViolation where
  decl : String
  reason : String
  deriving BEq, Ord

def resolveFormalRoot : IO System.FilePath := do
  if ← System.FilePath.pathExists "Keel.lean" then
    return "."
  if ← System.FilePath.pathExists ("formal" / "Keel.lean") then
    return "formal"
  let appDir ← IO.appDir
  return appDir / ".." / ".." / ".."

partial def collectLeanFiles (dir : System.FilePath) (relPrefix : List String) :
    IO (Array (String × Name)) := do
  if !(← dir.pathExists) then
    return #[]
  let entries ← dir.readDir
  let mut acc : Array (String × Name) := #[]
  for entry in entries do
    let fullPath := entry.path
    if ← fullPath.isDir then
      let sub ← collectLeanFiles fullPath (relPrefix ++ [entry.fileName])
      acc := acc ++ sub
    else if fullPath.extension == some "lean" then
      if let some stem := fullPath.fileStem then
        let parts := relPrefix ++ [stem]
        let modName := parts.foldl (fun n part => Name.str n part) Name.anonymous
        let relPath := String.intercalate "/" (relPrefix ++ [entry.fileName])
        acc := acc.push (relPath, modName)
  return acc

def sortUniqueStrings (xs : Array String) : Array String :=
  let sorted := xs.qsort (· < ·)
  sorted.foldl (init := #[]) fun acc s =>
    if acc.back? == some s then acc else acc.push s

def findDuplicateNames (names : List Name) : Array String := Id.run do
  let mut seen : Array Name := #[]
  let mut dups : Array String := #[]
  for name in names do
    if seen.contains name then
      dups := dups.push name.toString
    else
      seen := seen.push name
  return sortUniqueStrings dups

def dedupNames (names : List Name) : List Name := Id.run do
  let mut seen : Array Name := #[]
  for name in names do
    if !seen.contains name then
      seen := seen.push name
  return seen.toList

def sortUniqueAxiomViolations (xs : Array AxiomViolation) : Array AxiomViolation :=
  let sorted := xs.qsort fun a b =>
    if a.decl == b.decl then a.axiomName < b.axiomName else a.decl < b.decl
  sorted.foldl (init := #[]) fun acc item =>
    if acc.back? == some item then acc else acc.push item

def sortUniqueForbiddenViolations (xs : Array ForbiddenDeclViolation) :
    Array ForbiddenDeclViolation :=
  let sorted := xs.qsort fun a b =>
    if a.decl == b.decl then a.reason < b.reason else a.decl < b.decl
  sorted.foldl (init := #[]) fun acc item =>
    if acc.back? == some item then acc else acc.push item

def inspectForbidden (env : Environment) (name : Name) (cinfo : ConstantInfo) :
    Array ForbiddenDeclViolation := Id.run do
  let mut violations : Array ForbiddenDeclViolation := #[]
  let declStr := name.toString
  let skipOpaqueAndUnsafe := isCompilerAuxDecl env name
  match cinfo with
  | .axiomInfo _ =>
    violations := violations.push { decl := declStr, reason := "axiom" }
  | .opaqueInfo _ =>
    if !skipOpaqueAndUnsafe then
      violations := violations.push { decl := declStr, reason := "opaque" }
  | _ => pure ()
  if !skipOpaqueAndUnsafe && cinfo.isUnsafe then
    violations := violations.push { decl := declStr, reason := "unsafe" }
  if Lean.isExtern env name then
    violations := violations.push { decl := declStr, reason := "extern" }
  if (Lean.Compiler.getImplementedBy? env name).isSome then
    violations := violations.push { decl := declStr, reason := "implemented_by" }
  return violations

def renderReportJson
    (ok : Bool)
    (requiredCount : Nat)
    (verifiedCount : Nat)
    (checkedKeelDecls : Nat)
    (duplicateRequiredTheorems : Array String)
    (missingTheorems : Array String)
    (nonTheoremDecls : Array String)
    (unapprovedAxioms : Array AxiomViolation)
    (forbiddenDecls : Array ForbiddenDeclViolation)
    (unimportedFiles : Array String) : Json :=
  Json.mkObj [
    ("ok", Json.bool ok),
    ("requiredTheorems", Json.num requiredCount),
    ("verifiedTheorems", Json.num verifiedCount),
    ("checkedKeelDecls", Json.num checkedKeelDecls),
    ("approvedAxioms", Json.arr (approvedAxioms.toArray.map (fun n => Json.str n.toString))),
    ("duplicateRequiredTheorems", Json.arr (duplicateRequiredTheorems.map Json.str)),
    ("missingTheorems", Json.arr (missingTheorems.map Json.str)),
    ("nonTheoremDecls", Json.arr (nonTheoremDecls.map Json.str)),
    ("unapprovedAxioms", Json.arr (unapprovedAxioms.map fun v =>
      Json.mkObj [("decl", Json.str v.decl), ("axiom", Json.str v.axiomName)])),
    ("forbiddenDecls", Json.arr (forbiddenDecls.map fun v =>
      Json.mkObj [("decl", Json.str v.decl), ("reason", Json.str v.reason)])),
    ("unimportedFiles", Json.arr (unimportedFiles.map Json.str))
  ]

unsafe def runAudit : IO UInt32 := do
  let formalRoot ← resolveFormalRoot
  let leanLibDir := formalRoot / ".lake" / "build" / "lib" / "lean"
  let sysroot ← Lean.findSysroot
  Lean.initSearchPath sysroot [leanLibDir]
  Lean.enableInitializersExecution
  let env ← Lean.importModules #[{ module := `Keel }] {} (loadExts := true)

  let duplicateRequiredTheorems := findDuplicateNames requiredTheorems
  let uniqueRequiredTheorems := dedupNames requiredTheorems

  let mut missingTheorems : Array String := #[]
  let mut nonTheoremDecls : Array String := #[]
  let mut unapprovedAxioms : Array AxiomViolation := #[]
  let mut forbiddenDecls : Array ForbiddenDeclViolation := #[]
  let mut verifiedCount : Nat := 0

  for reqName in uniqueRequiredTheorems do
    match env.find? reqName with
    | none =>
      missingTheorems := missingTheorems.push reqName.toString
    | some (.thmInfo _) =>
      let axioms := collectDeclAxioms env reqName
      let mut hasBad := false
      for ax in axioms do
        if !approvedAxioms.contains ax then
          hasBad := true
          unapprovedAxioms := unapprovedAxioms.push {
            decl := reqName.toString
            axiomName := ax.toString
          }
      if !hasBad then
        verifiedCount := verifiedCount + 1
    | some _ =>
      nonTheoremDecls := nonTheoremDecls.push reqName.toString
      let axioms := collectDeclAxioms env reqName
      for ax in axioms do
        if !approvedAxioms.contains ax then
          unapprovedAxioms := unapprovedAxioms.push {
            decl := reqName.toString
            axiomName := ax.toString
          }

  let mut checkedKeelDecls : Nat := 0
  let modNames := env.header.moduleNames
  let modData := env.header.moduleData
  for idx in [:modNames.size] do
    let modName := modNames[idx]!
    if isKeelModule modName then
      let mdata := modData[idx]!
      for cIdx in [:mdata.constNames.size] do
        let name := mdata.constNames[cIdx]!
        let cinfo := mdata.constants[cIdx]!
        checkedKeelDecls := checkedKeelDecls + 1
        let fViolations := inspectForbidden env name cinfo
        forbiddenDecls := forbiddenDecls ++ fViolations
        let axioms := collectDeclAxioms env name
        for ax in axioms do
          if !approvedAxioms.contains ax then
            unapprovedAxioms := unapprovedAxioms.push {
              decl := name.toString
              axiomName := ax.toString
            }

  let keelSubdir := formalRoot / "Keel"
  let diskFiles ← collectLeanFiles keelSubdir ["Keel"]
  let mut unimportedFiles : Array String := #[]
  for (relPath, modName) in diskFiles do
    if !modNames.contains modName then
      unimportedFiles := unimportedFiles.push relPath

  let sortedMissing := sortUniqueStrings missingTheorems
  let sortedNonTheorem := sortUniqueStrings nonTheoremDecls
  let sortedUnapproved := sortUniqueAxiomViolations unapprovedAxioms
  let sortedForbidden := sortUniqueForbiddenViolations forbiddenDecls
  let sortedUnimported := sortUniqueStrings unimportedFiles

  let ok :=
    duplicateRequiredTheorems.isEmpty &&
    sortedMissing.isEmpty &&
    sortedNonTheorem.isEmpty &&
    sortedUnapproved.isEmpty &&
    sortedForbidden.isEmpty &&
    sortedUnimported.isEmpty

  let report := renderReportJson
    ok
    requiredTheorems.length
    verifiedCount
    checkedKeelDecls
    duplicateRequiredTheorems
    sortedMissing
    sortedNonTheorem
    sortedUnapproved
    sortedForbidden
    sortedUnimported

  IO.println report.compress
  return if ok then 0 else 1

end KeelAudit

unsafe def main (args : List String) : IO UInt32 := do
  match args with
  | [] | ["--json"] =>
    KeelAudit.runAudit
  | _ =>
    let errJson := Lean.Json.mkObj [
      ("ok", Lean.Json.bool false),
      ("error", Lean.Json.str "usage: keel-formal-audit [--json]")
    ]
    IO.println errJson.compress
    return 1
