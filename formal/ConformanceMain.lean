import Lean
import Keel

open Lean

namespace KeelConformance

def parseIntStr (j : Json) : Except String Int := do
  let s ← j.getStr?
  match s.toInt? with
  | some n => pure n
  | none => throw s!"invalid integer string: {s}"

def getIntStrField (obj : Json) (field : String) : Except String Int := do
  let v ← obj.getObjVal? field
  parseIntStr v

def getNatField (obj : Json) (field : String) : Except String Nat := do
  let v ← obj.getObjVal? field
  v.getNat?

def getStrField (obj : Json) (field : String) : Except String String := do
  let v ← obj.getObjVal? field
  v.getStr?

def getBoolField (obj : Json) (field : String) : Except String Bool := do
  let v ← obj.getObjVal? field
  v.getBool?

def getArrField (obj : Json) (field : String) : Except String (Array Json) := do
  let v ← obj.getObjVal? field
  v.getArr?

def getOptArrField (obj : Json) (field : String) : Except String (Option (Array Json)) := do
  match obj.getObjVal? field with
  | .error _ => pure none
  | .ok v => pure (some (← v.getArr?))

def getOptStrField (obj : Json) (field : String) : Except String (Option String) := do
  let v ← obj.getObjVal? field
  match v with
  | .null => pure none
  | _ => pure (some (← v.getStr?))

def encodeOptionMoney : Option Keel.Money.Money → Json
  | none => Json.null
  | some m => Json.str (toString (Keel.Money.yenOf m))

def encodeOptionBreakdown : Option Keel.Tax.TaxBreakdown → Json
  | none => Json.null
  | some b =>
    Json.mkObj [
      ("subtotal", Json.str (toString (Keel.Money.yenOf b.subtotal))),
      ("tax", Json.str (toString (Keel.Money.yenOf b.tax))),
      ("total", Json.str (toString (Keel.Money.yenOf b.total)))
    ]

def encodeVerdict : Keel.QaVerdict.QaReportVerdict → Json
  | .passed => Json.str "passed"
  | .passed_with_pending => Json.str "passed_with_pending"
  | .failed => Json.str "failed"
  | .guard_violation => Json.str "guard_violation"
  | .not_run => Json.str "not_run"

def encodeAccessResult : Keel.Access.OpenApiAccessCheckResult → Json
  | .ok => Json.str "ok"
  | .roleMismatch => Json.str "roleMismatch"
  | .invalidAccess => Json.str "invalidAccess"

def evalConstants : Json :=
  Json.mkObj [
    ("maxSafeYen", Json.str (toString Keel.Money.MAX_SAFE_YEN)),
    ("minSafeYen", Json.str (toString Keel.Money.MIN_SAFE_YEN)),
    ("maxUnitPrice", Json.str (toString Keel.Money.MAX_UNIT_PRICE)),
    ("maxLineQuantity", Json.str (toString Keel.Money.MAX_LINE_QUANTITY)),
    ("defaultTaxRatePercent", Json.str (toString Keel.Tax.DEFAULT_TAX_RATE_PERCENT))
  ]

def evalParseMoney (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let n ← parseIntStr item
    pure (encodeOptionMoney (Keel.Money.parseMoney n))

def evalUnitPriceAndQuantity (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let uVal ← getIntStrField item "unitPrice"
    let qVal ← getIntStrField item "lineQuantity"
    let res : Option Keel.Money.Money := do
      let u ← Keel.Money.parseUnitPrice uVal
      let q ← Keel.Money.parseLineQuantity qVal
      pure (Keel.Money.lineAmount u q)
    pure (encodeOptionMoney res)

def evalAddMoney (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let aVal ← getIntStrField item "a"
    let bVal ← getIntStrField item "b"
    let res : Option Keel.Money.Money := do
      let ma ← Keel.Money.parseMoney aVal
      let mb ← Keel.Money.parseMoney bVal
      Keel.Money.addMoney ma mb
    pure (encodeOptionMoney res)

def evalMultiplyMoney (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let amountVal ← getIntStrField item "amount"
    let digitsVal ← getIntStrField item "digits"
    let scaleVal ← getNatField item "scale"
    let res : Option Keel.Money.Money := do
      let m ← Keel.Money.parseMoney amountVal
      Keel.Money.multiplyMoney m { digits := digitsVal, scale := scaleVal }
    pure (encodeOptionMoney res)

def evalSumMoney (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let elems ← item.getArr?
    let ints ← elems.mapM parseIntStr
    let res : Option Keel.Money.Money := do
      let monies ← ints.toList.mapM Keel.Money.parseMoney
      Keel.Money.sumMoney monies
    pure (encodeOptionMoney res)

def evalCalcTax (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let subVal ← getIntStrField item "subtotal"
    let rateDigits ← getIntStrField item "rateDigits"
    let rateScale ← getNatField item "rateScale"
    let res : Option Keel.Money.Money := do
      let sub ← Keel.Money.parseMoney subVal
      Keel.Tax.calcTaxSigned sub rateDigits rateScale
    pure (encodeOptionMoney res)

def evalCalcTotalWithTax (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let subVal ← getIntStrField item "subtotal"
    let rateDigits ← getIntStrField item "rateDigits"
    let rateScale ← getNatField item "rateScale"
    let res : Option Keel.Tax.TaxBreakdown :=
      if rateDigits < 0 then
        none
      else do
        let sub ← Keel.Money.parseMoney subVal
        Keel.Tax.calcTotalWithTax sub { digits := rateDigits.toNat, scale := rateScale }
    pure (encodeOptionBreakdown res)

def evalInvoiceTotalWithTax (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let rawLines ← getArrField item "lines"
    let rateDigits ← getNatField item "rateDigits"
    let rateScale ← getNatField item "rateScale"
    let parsedPairs ← rawLines.mapM fun line => do
      let uVal ← getIntStrField line "unitPrice"
      let qVal ← getIntStrField line "quantity"
      pure (uVal, qVal)
    let res : Option Keel.Tax.TaxBreakdown := do
      let lines ← parsedPairs.toList.mapM fun (uVal, qVal) => do
        let u ← Keel.Money.parseUnitPrice uVal
        let q ← Keel.Money.parseLineQuantity qVal
        pure (u, q)
      Keel.Tax.invoiceTotalWithTax lines { digits := rateDigits, scale := rateScale }
    pure (encodeOptionBreakdown res)

def parseFailureCategory : String → Except String Keel.QaVerdict.QaFailureCategory
  | "check_failed" => pure .check_failed
  | "usage_error" => pure .usage_error
  | "infra_error" => pure .infra_error
  | "app_setup_error" => pure .app_setup_error
  | "lock_unavailable" => pure .lock_unavailable
  | "guard_violation" => pure .guard_violation
  | "interrupted" => pure .interrupted
  | other => throw s!"unknown qa failure category: {other}"

def parseQaCoverage (cov : Json) : Except String Keel.QaVerdict.QaRunCoverage := do
  let status ← getStrField cov "status"
  match status with
  | "unavailable" => pure .unavailable
  | "evaluated" =>
    let total ← getNatField cov "total"
    let untestedCount ← getNatField cov "untestedCount"
    let unreadableCount ← getNatField cov "unreadableCount"
    pure (.evaluated total untestedCount unreadableCount)
  | other => throw s!"unknown qa coverage status: {other}"

def evalQaVerdict (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let okFlag ← getBoolField item "ok"
    let category ← getStrField item "category"
    let pendingCount ← getNatField item "pendingCount"
    let covJson ← item.getObjVal? "coverage"
    let coverage ← parseQaCoverage covJson
    let outcome : Keel.QaVerdict.QaRunOutcome ←
      if okFlag then
        if category == "ok" then
          pure .ok
        else
          throw s!"expected category 'ok' when ok=true, got: {category}"
      else
        pure (.failed (← parseFailureCategory category))
    let verdict := Keel.QaVerdict.classifyQaReportVerdict { outcome, pendingCount, coverage }
    pure (encodeVerdict verdict)

def parseOpenApiAccess (j : Json) : Except String Keel.Access.OpenApiAccess :=
  match j with
  | .str "public" => pure .publicAccess
  | .arr items => do
    let roles ← items.mapM Json.getStr?
    pure (.roles roles.toList)
  | _ => throw "openApi must be \"public\" or an array of strings"

def evalOpenApiAccess (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let openApiJson ← item.getObjVal? "openApi"
    let openApi ← parseOpenApiAccess openApiJson
    let fmJson ← getArrField item "featureMapRoles"
    let fmRoles ← fmJson.mapM Json.getStr?
    let res := Keel.Access.checkOpenApiAccess openApi fmRoles.toList
    pure (encodeAccessResult res)

def parseAppErrorKind : String → Except String Keel.PaginationHttp.AppErrorKind
  | "InvalidArgument" | "invalidArgument" => pure .invalidArgument
  | "FailedPrecondition" | "failedPrecondition" => pure .failedPrecondition
  | "Unauthenticated" | "unauthenticated" => pure .unauthenticated
  | "PermissionDenied" | "permissionDenied" => pure .permissionDenied
  | "NotFound" | "notFound" => pure .notFound
  | "AlreadyExists" | "alreadyExists" => pure .alreadyExists
  | "StateConflict" | "stateConflict" => pure .stateConflict
  | "Aborted" | "aborted" => pure .aborted
  | "Internal" | "internal" => pure .internal
  | "Unavailable" | "unavailable" => pure .unavailable
  | other => throw s!"unknown AppErrorKind: {other}"

def encodeAcquireOutcome : Keel.Idempotency.AcquireOutcome → Json
  | .acquired claim =>
    Json.mkObj [
      ("kind", Json.str "acquired"),
      ("fencingToken", Json.num claim.fencingToken)
    ]
  | .replay status body =>
    Json.mkObj [
      ("kind", Json.str "replay"),
      ("status", Json.num status),
      ("body", Json.str body)
    ]
  | .conflict =>
    Json.mkObj [("kind", Json.str "conflict")]
  | .inProgress =>
    Json.mkObj [("kind", Json.str "inProgress")]

def encodeSettleOutcome : Keel.Idempotency.SettleOutcome → Json
  | .settled => Json.mkObj [("kind", Json.str "settled")]
  | .leaseLost => Json.mkObj [("kind", Json.str "leaseLost")]

def evalIdempotencyStep (leaseDurationMs : Nat) (state : Keel.Idempotency.StoreState)
    (step : Json) : Except String (Json × Keel.Idempotency.StoreState) := do
  let op ← getStrField step "op"
  let tenantId ← getNatField step "tenantId"
  let scope ← getStrField step "scope"
  let key ← getStrField step "key"
  let requestHash ← getStrField step "requestHash"
  let slot : Keel.Idempotency.IdempotencySlotKey := { tenantId, scope, key }
  match op with
  | "acquire" =>
    let nowMs ← getIntStrField step "nowMs"
    let (outcome, nextState) :=
      Keel.Idempotency.acquire state leaseDurationMs nowMs { slot, requestHash }
    pure (encodeAcquireOutcome outcome, nextState)
  | "complete" =>
    let txTenantId ← getNatField step "txTenantId"
    let fencingToken ← getNatField step "fencingToken"
    let status ← getNatField step "status"
    let body ← getStrField step "body"
    let claim : Keel.Idempotency.LeaseClaim := { slot, requestHash, fencingToken }
    match Keel.Idempotency.complete state txTenantId claim status body with
    | none =>
      pure (Json.mkObj [("kind", Json.str "tenantMismatch")], state)
    | some (outcome, nextState) =>
      pure (encodeSettleOutcome outcome, nextState)
  | "release" =>
    let fencingToken ← getNatField step "fencingToken"
    let claim : Keel.Idempotency.LeaseClaim := { slot, requestHash, fencingToken }
    let (outcome, nextState) := Keel.Idempotency.release state claim
    pure (encodeSettleOutcome outcome, nextState)
  | other => throw s!"unknown idempotency step op: {other}"

def evalIdempotencyTrace (traces : Array Json) : Except String (Array Json) :=
  traces.mapM fun trace => do
    let leaseDurationMs ← getNatField trace "leaseDurationMs"
    let steps ← getArrField trace "steps"
    let mut state : Keel.Idempotency.StoreState := {}
    let mut outcomes : Array Json := #[]
    for step in steps do
      let (outJson, nextState) ← evalIdempotencyStep leaseDurationMs state step
      outcomes := outcomes.push outJson
      state := nextState
    pure (Json.arr outcomes)

def evalPagination (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let pageVal ← getIntStrField item "page"
    let limitVal ← getIntStrField item "limit"
    let totalVal ← getIntStrField item "total"
    let listLen ← getNatField item "listLen"
    match Keel.PaginationHttp.parsePaginationQueryValues pageVal limitVal with
    | none => pure Json.null
    | some (page, limit) =>
      let offset := Keel.PaginationHttp.paginationOffset page limit
      let totalPagesJson : Json :=
        if 0 ≤ totalVal ∧ totalVal ≤ (Keel.PaginationHttp.MAX_SAFE_INT : Int) then
          Json.str (toString (Keel.PaginationHttp.totalPages totalVal.toNat limit))
        else
          Json.null
      let sliced := Keel.PaginationHttp.slicePage (List.range listLen) page limit
      pure <| Json.mkObj [
        ("page", Json.str (toString page)),
        ("limit", Json.str (toString limit)),
        ("offset", Json.str (toString offset)),
        ("totalPages", totalPagesJson),
        ("slice", Json.arr (sliced.toArray.map (fun (n : Nat) => Json.num n)))
      ]

def evalCanonicalPath (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let path ← item.getStr?
    pure (Json.bool (Keel.PaginationHttp.isCanonicalRequestPath path))

def evalHttpErrorMapping (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let kindName ← item.getStr?
    let kind ← parseAppErrorKind kindName
    pure <| Json.mkObj [
      ("status", Json.num (Keel.PaginationHttp.httpErrorStatus kind)),
      ("retryable", Json.bool (Keel.PaginationHttp.httpErrorRetryable kind)),
      ("masksMessage", Json.bool (Keel.PaginationHttp.masksErrorMessage kind))
    ]

def parseHandlerOutcome (j : Json) : Except String (Except Keel.PaginationHttp.AppErrorKind Nat) := do
  let okFlag ← getBoolField j "ok"
  if okFlag then
    let status ← getNatField j "status"
    pure (.ok status)
  else
    let kindName ← getStrField j "kind"
    let kind ← parseAppErrorKind kindName
    pure (.error kind)

def evalProtectedRouteGate (items : Array Json) : Except String (Array Json) :=
  items.mapM fun item => do
    let pathCanonical ← getBoolField item "pathCanonical"
    let routeMatched ← getBoolField item "routeMatched"
    let allowedJson ← getArrField item "allowedRoles"
    let allowedRoles ← allowedJson.mapM Json.getStr?
    let callerRole ← getOptStrField item "callerRole"
    let inputValid ← getBoolField item "inputValid"
    let handlerJson ← item.getObjVal? "handlerOutcome"
    let handlerOutcome ← parseHandlerOutcome handlerJson
    match Keel.PaginationHttp.evaluateProtectedRouteGate
      pathCanonical routeMatched allowedRoles.toList callerRole inputValid handlerOutcome with
    | .ok status =>
      pure <| Json.mkObj [("ok", Json.bool true), ("status", Json.num status)]
    | .error status =>
      pure <| Json.mkObj [("ok", Json.bool false), ("status", Json.num status)]

def parseScopedOpEntry (entry : Json) : Except String (Nat × Keel.Access.ScopedOp) := do
  let actorTenant ← getNatField entry "actorTenant"
  let op ← getStrField entry "op"
  let id ← getNatField entry "id"
  match op with
  | "insert" =>
    let payload ← getNatField entry "payload"
    pure (actorTenant, .insert id payload)
  | "update" | "updateOptimistic" =>
    let expectedVersion ← getNatField entry "expectedVersion"
    let newPayload ← getNatField entry "newPayload"
    pure (actorTenant, .updateOptimistic id expectedVersion newPayload)
  | "softDelete" =>
    let expectedVersion ← getNatField entry "expectedVersion"
    pure (actorTenant, .softDelete id expectedVersion)
  | other => throw s!"unknown scoped op: {other}"

def encodeScopedRow (row : Keel.Access.ScopedRow) : Json :=
  Json.mkObj [
    ("id", Json.num row.id),
    ("tenant", Json.num row.tenantId),
    ("payload", Json.num row.payload),
    ("version", Json.num row.version)
  ]

def evalScopedRepoTrace (traces : Array Json) : Except String (Array Json) :=
  traces.mapM fun trace => do
    let opsJson ← getArrField trace "ops"
    let parsedOps ← opsJson.mapM parseScopedOpEntry
    let finalRows := parsedOps.foldl
      (fun rows (actorTenant, op) => Keel.Access.applyScopedOps actorTenant [op] rows)
      []
    let obsJson ← getArrField trace "observations"
    let results ← obsJson.mapM fun obs => do
      let readerTenant ← getNatField obs "readerTenant"
      let queryId ← getNatField obs "queryId"
      let visible := Keel.Access.scopedReadVisible readerTenant finalRows
      match visible.find? fun r => r.id == queryId with
      | none => pure Json.null
      | some row => pure (encodeScopedRow row)
    pure (Json.arr results)

def evaluateRequest (root : Json) : Except String Json := do
  let parseMoneyRes ← evalParseMoney (← getArrField root "parseMoney")
  let unitPriceRes ← evalUnitPriceAndQuantity (← getArrField root "unitPriceAndQuantity")
  let addMoneyRes ← evalAddMoney (← getArrField root "addMoney")
  let multiplyMoneyRes ← evalMultiplyMoney (← getArrField root "multiplyMoney")
  let sumMoneyRes ← evalSumMoney (← getArrField root "sumMoney")
  let calcTaxRes ← evalCalcTax (← getArrField root "calcTax")
  let calcTotalRes ← evalCalcTotalWithTax (← getArrField root "calcTotalWithTax")
  let invoiceTotalRes ← evalInvoiceTotalWithTax (← getArrField root "invoiceTotalWithTax")
  let qaVerdictRes ← evalQaVerdict (← getArrField root "qaVerdict")
  let openApiAccessRes ← evalOpenApiAccess (← getArrField root "openApiAccess")
  let mut fields : List (String × Json) := [
    ("ok", Json.bool true),
    ("constants", evalConstants),
    ("parseMoney", Json.arr parseMoneyRes),
    ("unitPriceAndQuantity", Json.arr unitPriceRes),
    ("addMoney", Json.arr addMoneyRes),
    ("multiplyMoney", Json.arr multiplyMoneyRes),
    ("sumMoney", Json.arr sumMoneyRes),
    ("calcTax", Json.arr calcTaxRes),
    ("calcTotalWithTax", Json.arr calcTotalRes),
    ("invoiceTotalWithTax", Json.arr invoiceTotalRes),
    ("qaVerdict", Json.arr qaVerdictRes),
    ("openApiAccess", Json.arr openApiAccessRes)
  ]
  if let some items ← getOptArrField root "idempotencyTrace" then
    fields := fields ++ [("idempotencyTrace", Json.arr (← evalIdempotencyTrace items))]
  if let some items ← getOptArrField root "pagination" then
    fields := fields ++ [("pagination", Json.arr (← evalPagination items))]
  if let some items ← getOptArrField root "canonicalPath" then
    fields := fields ++ [("canonicalPath", Json.arr (← evalCanonicalPath items))]
  if let some items ← getOptArrField root "httpErrorMapping" then
    fields := fields ++ [("httpErrorMapping", Json.arr (← evalHttpErrorMapping items))]
  if let some items ← getOptArrField root "protectedRouteGate" then
    fields := fields ++ [("protectedRouteGate", Json.arr (← evalProtectedRouteGate items))]
  if let some items ← getOptArrField root "scopedRepoTrace" then
    fields := fields ++ [("scopedRepoTrace", Json.arr (← evalScopedRepoTrace items))]
  pure (Json.mkObj fields)

end KeelConformance

def main : IO UInt32 := do
  let input ← (← IO.getStdin).readToEnd
  match Lean.Json.parse input >>= KeelConformance.evaluateRequest with
  | .ok report =>
    IO.println report.compress
    return 0
  | .error msg =>
    let errJson := Lean.Json.mkObj [
      ("ok", Lean.Json.bool false),
      ("error", Lean.Json.str msg)
    ]
    IO.println errJson.compress
    return 1
