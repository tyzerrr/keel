import Keel.Money

namespace Keel.Tax

open Keel.Money

def DEFAULT_TAX_RATE_PERCENT : Nat := 10

structure TaxRate where
  digits : Nat
  scale : Nat
  deriving DecidableEq, Repr

def defaultTaxRate : TaxRate := { digits := DEFAULT_TAX_RATE_PERCENT, scale := 0 }

structure TaxBreakdown where
  subtotal : Money
  tax : Money
  total : Money
  deriving DecidableEq, Repr

def calcTax (subtotal : Money) (rate : TaxRate := defaultTaxRate) : Option Money :=
  if subtotal.val < 0 then
    none
  else
    parseMoney (mulDivTrunc subtotal { digits := Int.ofNat rate.digits, scale := rate.scale } 2)

def calcTaxSigned (subtotal : Money) (rateDigits : Int) (rateScale : Nat) : Option Money :=
  if subtotal.val < 0 || rateDigits < 0 then
    none
  else
    calcTax subtotal { digits := rateDigits.toNat, scale := rateScale }

def calcTotalWithTax (subtotal : Money) (rate : TaxRate := defaultTaxRate) :
    Option TaxBreakdown :=
  match calcTax subtotal rate with
  | none => none
  | some tax =>
    match addMoney subtotal tax with
    | none => none
    | some total => some { subtotal, tax, total }

def invoiceTotalWithTax (lines : List (UnitPrice × LineQuantity))
    (rate : TaxRate := defaultTaxRate) : Option TaxBreakdown :=
  match sumMoney (lines.map fun (u, q) => lineAmount u q) with
  | none => none
  | some sub => calcTotalWithTax sub rate

def maxUnitPrice : UnitPrice := ⟨MAX_UNIT_PRICE, by decide, by decide⟩

def maxLineQuantity : LineQuantity := ⟨MAX_LINE_QUANTITY, by decide, by decide⟩

def exactTaxFloor (s : Int) (r : TaxRate) : Int :=
  s * Int.ofNat r.digits / (10 : Int) ^ (r.scale + 2)

theorem scaleFactor_pos (n : Nat) : 0 < (10 : Int) ^ n :=
  Int.pow_pos (by decide)

theorem calcTax_eq_floor (s : Money) (r : TaxRate) (hs : 0 ≤ s.val) :
    calcTax s r = parseMoney (exactTaxFloor s.val r) := by
  unfold calcTax mulDivTrunc exactTaxFloor
  rw [ite_eq_right (Int.not_lt.mpr hs)]
  exact congrArg parseMoney
    (Int.tdiv_eq_ediv_of_nonneg (Int.mul_nonneg hs (Int.natCast_nonneg _)))

theorem exactTaxFloor_nonneg (s : Int) (r : TaxRate) (hs : 0 ≤ s) : 0 ≤ exactTaxFloor s r :=
  Int.ediv_nonneg (Int.mul_nonneg hs (Int.natCast_nonneg _)) (Int.le_of_lt (scaleFactor_pos _))

theorem calcTax_some (s : Money) (r : TaxRate) (t : Money) (h : calcTax s r = some t) :
    0 ≤ s.val ∧ t.val = exactTaxFloor s.val r := by
  have hs : 0 ≤ s.val := by
    apply Int.not_lt.mp
    intro hNeg
    simp [calcTax, hNeg] at h
  rw [calcTax_eq_floor s r hs] at h
  exact ⟨hs, parseMoney_val _ _ h⟩

theorem calcTax_neg_subtotal_none :
    ∀ (s : Money) (r : TaxRate), s.val < 0 → calcTax s r = none :=
  fun _ _ h => ite_eq_left h

theorem calcTax_zero_rate :
    ∀ (s : Money) (scale : Nat), 0 ≤ s.val →
      calcTax s { digits := 0, scale := scale } = some zeroMoney := by
  intro s scale hs
  rw [calcTax_eq_floor _ _ hs]
  have h : exactTaxFloor s.val { digits := 0, scale := scale } = zeroMoney.val := by
    simp [exactTaxFloor, zeroMoney]
  rw [h]
  exact parseMoney_self zeroMoney

theorem calcTax_zero_subtotal : ∀ (r : TaxRate), calcTax zeroMoney r = some zeroMoney := by
  intro r
  rw [calcTax_eq_floor _ _ (by decide)]
  have h : exactTaxFloor zeroMoney.val r = zeroMoney.val := by
    simp [exactTaxFloor, zeroMoney]
  rw [h]
  exact parseMoney_self zeroMoney

theorem calcTax_nonneg :
    ∀ (s : Money) (r : TaxRate) (t : Money), calcTax s r = some t → 0 ≤ t.val := by
  intro s r t h
  obtain ⟨hs, ht⟩ := calcTax_some s r t h
  rw [ht]
  exact exactTaxFloor_nonneg _ _ hs

theorem calcTax_never_exceeds_exact :
    ∀ (s : Money) (r : TaxRate) (t : Money), calcTax s r = some t →
      t.val * ((10 : Int) ^ (r.scale + 2)) ≤ s.val * Int.ofNat r.digits := by
  intro s r t h
  rw [(calcTax_some s r t h).2]
  exact Int.ediv_mul_le _ (Int.ne_of_gt (scaleFactor_pos _))

theorem calcTax_error_lt_one_yen :
    ∀ (s : Money) (r : TaxRate) (t : Money), calcTax s r = some t →
      s.val * Int.ofNat r.digits < (t.val + 1) * ((10 : Int) ^ (r.scale + 2)) := by
  intro s r t h
  rw [(calcTax_some s r t h).2]
  exact Int.lt_ediv_add_one_mul_self _ (scaleFactor_pos _)

theorem calcTax_some_of_floor_le (s : Money) (r : TaxRate) (t₂ : Money) (hs : 0 ≤ s.val)
    (hLe : exactTaxFloor s.val r ≤ t₂.val) :
    ∃ t₁ : Money, calcTax s r = some t₁ ∧ t₁.val ≤ t₂.val := by
  have hNonneg := exactTaxFloor_nonneg s.val r hs
  have hSafe : isSafeYen (exactTaxFloor s.val r) :=
    ⟨Int.le_trans (by decide) hNonneg, Int.le_trans hLe t₂.hSafe.2⟩
  exact ⟨⟨_, hSafe⟩, by rw [calcTax_eq_floor s r hs, parseMoney_of_safe _ hSafe], hLe⟩

theorem calcTax_monotone_subtotal :
    ∀ (s₁ s₂ : Money) (r : TaxRate) (t₂ : Money), 0 ≤ s₁.val → s₁.val ≤ s₂.val →
      calcTax s₂ r = some t₂ → ∃ t₁ : Money, calcTax s₁ r = some t₁ ∧ t₁.val ≤ t₂.val := by
  intro s₁ s₂ r t₂ hs₁ hLe h
  apply calcTax_some_of_floor_le s₁ r t₂ hs₁
  rw [(calcTax_some s₂ r t₂ h).2]
  exact Int.ediv_le_ediv (scaleFactor_pos _)
    (Int.mul_le_mul_of_nonneg_right hLe (Int.natCast_nonneg _))

theorem calcTax_monotone_rate :
    ∀ (s : Money) (d₁ d₂ scale : Nat) (t₂ : Money), 0 ≤ s.val → d₁ ≤ d₂ →
      calcTax s { digits := d₂, scale := scale } = some t₂ →
      ∃ t₁ : Money, calcTax s { digits := d₁, scale := scale } = some t₁ ∧ t₁.val ≤ t₂.val := by
  intro s d₁ d₂ scale t₂ hs hLe h
  apply calcTax_some_of_floor_le s _ t₂ hs
  rw [(calcTax_some s _ t₂ h).2]
  exact Int.ediv_le_ediv (scaleFactor_pos _)
    (Int.mul_le_mul_of_nonneg_left (Int.ofNat_le.mpr hLe) hs)

theorem calcTotalWithTax_breakdown :
    ∀ (s : Money) (r : TaxRate) (b : TaxBreakdown), calcTotalWithTax s r = some b →
      b.subtotal = s ∧ b.total.val = b.subtotal.val + b.tax.val ∧ 0 ≤ b.tax.val ∧
        b.subtotal.val ≤ b.total.val := by
  intro s r b h
  unfold calcTotalWithTax at h
  split at h
  · cases h
  · rename_i tax hTax
    split at h
    · cases h
    · rename_i total hTotal
      cases h
      have hNonneg := calcTax_nonneg s r tax hTax
      have hVal := parseMoney_val _ _ hTotal
      exact ⟨rfl, hVal, hNonneg, by simp only; omega⟩

theorem exactTaxFloor_le_tenth (s : Int) (r : TaxRate) (hs : 0 ≤ s)
    (hRate : r.digits ≤ 10 * 10 ^ r.scale) : 10 * exactTaxFloor s r ≤ s := by
  have hPos := scaleFactor_pos r.scale
  have hRate' : Int.ofNat r.digits ≤ 10 * (10 : Int) ^ r.scale := by
    have h := Int.ofNat_le.mpr hRate
    simpa using h
  have hProduct : s * Int.ofNat r.digits ≤ s * (10 * (10 : Int) ^ r.scale) :=
    Int.mul_le_mul_of_nonneg_left hRate' hs
  have hFloor : exactTaxFloor s r * (10 : Int) ^ (r.scale + 2) ≤ s * Int.ofNat r.digits :=
    Int.ediv_mul_le _ (Int.ne_of_gt (scaleFactor_pos _))
  have hLeft : exactTaxFloor s r * (10 : Int) ^ (r.scale + 2) =
      10 * exactTaxFloor s r * (10 * (10 : Int) ^ r.scale) := by
    rw [Int.pow_add]
    generalize (10 : Int) ^ r.scale = p
    generalize exactTaxFloor s r = t
    grind
  rw [hLeft] at hFloor
  exact Int.le_of_mul_le_mul_right (Int.le_trans hFloor hProduct) (by omega)

theorem lineAmounts_bounded (lines : List (UnitPrice × LineQuantity)) :
    ∀ x ∈ lines.map (fun (u, q) => lineAmount u q),
      0 ≤ x.val ∧ x.val ≤ MAX_UNIT_PRICE * MAX_LINE_QUANTITY := by
  intro x hx
  obtain ⟨line, _, rfl⟩ := List.mem_map.mp hx
  exact lineAmount_bounds line.1 line.2

theorem invoice_818_lines_safe :
    ∀ (lines : List (UnitPrice × LineQuantity)) (r : TaxRate), lines.length ≤ 818 →
      r.digits ≤ 10 * (10 ^ r.scale) → (invoiceTotalWithTax lines r).isSome = true := by
  intro lines r hLen hRate
  obtain ⟨sub, hSub, hNonneg, hUpper⟩ := sumMoney_isSome_of_bounded
    (MAX_UNIT_PRICE * MAX_LINE_QUANTITY) _ (lineAmounts_bounded lines)
    (by simp only [List.length_map, MAX_UNIT_PRICE, MAX_LINE_QUANTITY, MAX_SAFE_YEN]; omega)
  have hTaxNonneg := exactTaxFloor_nonneg sub.val r hNonneg
  have hTenth := exactTaxFloor_le_tenth sub.val r hNonneg hRate
  simp only [List.length_map, MAX_UNIT_PRICE, MAX_LINE_QUANTITY] at hUpper
  have hTaxSafe : isSafeYen (exactTaxFloor sub.val r) := by
    simp only [isSafeYen, MIN_SAFE_YEN, MAX_SAFE_YEN]
    omega
  have hTotalSafe : isSafeYen (sub.val + exactTaxFloor sub.val r) := by
    simp only [isSafeYen, MIN_SAFE_YEN, MAX_SAFE_YEN]
    omega
  have hTax : calcTax sub r = some ⟨_, hTaxSafe⟩ := by
    rw [calcTax_eq_floor sub r hNonneg, parseMoney_of_safe _ hTaxSafe]
  have hTotal : addMoney sub ⟨_, hTaxSafe⟩ = some ⟨_, hTotalSafe⟩ :=
    parseMoney_of_safe _ hTotalSafe
  simp only [invoiceTotalWithTax, hSub, calcTotalWithTax, hTax, hTotal, Option.isSome_some]

theorem calcTotalWithTax_overflow (s : Money)
    (h : MAX_SAFE_YEN < s.val + exactTaxFloor s.val defaultTaxRate) :
    calcTotalWithTax s defaultTaxRate = none := by
  unfold calcTotalWithTax
  split
  · rfl
  · rename_i tax hTax
    have hVal := (calcTax_some s defaultTaxRate tax hTax).2
    have hUnsafe : ¬isSafeYen (s.val + tax.val) := by
      intro hSafe
      exact Int.not_lt.mpr hSafe.2 (hVal ▸ h)
    have hTotal : addMoney s tax = none := parseMoney_of_not_safe _ hUnsafe
    rw [hTotal]

theorem invoice_819_max_lines_overflows :
    let lines := List.replicate 819 (maxUnitPrice, maxLineQuantity)
    (sumMoney (lines.map fun (u, q) => lineAmount u q)).isSome = true ∧
      invoiceTotalWithTax lines defaultTaxRate = none := by
  intro lines
  obtain ⟨sub, hSub, _, _⟩ := sumMoney_isSome_of_bounded
    (MAX_UNIT_PRICE * MAX_LINE_QUANTITY) _ (lineAmounts_bounded lines)
    (by
      simp only [lines, List.length_map, List.length_replicate]
      decide)
  have hVal : sub.val = 8189918018100819 := by
    rw [sumMoney_val_of_some _ sub hSub]
    simp only [lines, List.map_replicate, List.sum_replicate_int]
    decide
  refine ⟨by rw [hSub]; rfl, ?_⟩
  simp only [invoiceTotalWithTax, hSub]
  apply calcTotalWithTax_overflow
  rw [hVal]
  decide

end Keel.Tax
