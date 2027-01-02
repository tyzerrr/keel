namespace Keel.Money

def MAX_SAFE_YEN : Int := 9007199254740991

def MIN_SAFE_YEN : Int := -9007199254740991

def MAX_UNIT_PRICE : Int := 99999999

def MAX_LINE_QUANTITY : Int := 99999

def isSafeYen (n : Int) : Prop := MIN_SAFE_YEN ≤ n ∧ n ≤ MAX_SAFE_YEN

instance (n : Int) : Decidable (isSafeYen n) :=
  inferInstanceAs (Decidable (MIN_SAFE_YEN ≤ n ∧ n ≤ MAX_SAFE_YEN))

structure Money where
  val : Int
  hSafe : isSafeYen val
  deriving DecidableEq, Repr

def zeroMoney : Money := ⟨0, by decide⟩

structure UnitPrice where
  val : Int
  hLower : 0 ≤ val
  hUpper : val ≤ MAX_UNIT_PRICE
  deriving DecidableEq, Repr

structure LineQuantity where
  val : Int
  hLower : 1 ≤ val
  hUpper : val ≤ MAX_LINE_QUANTITY
  deriving DecidableEq, Repr

structure DecimalFactor where
  digits : Int
  scale : Nat
  deriving DecidableEq, Repr

def parseMoney (n : Int) : Option Money :=
  if h : isSafeYen n then some ⟨n, h⟩ else none

def parseUnitPrice (n : Int) : Option UnitPrice :=
  if h : 0 ≤ n ∧ n ≤ MAX_UNIT_PRICE then some ⟨n, h.1, h.2⟩ else none

def parseLineQuantity (n : Int) : Option LineQuantity :=
  if h : 1 ≤ n ∧ n ≤ MAX_LINE_QUANTITY then some ⟨n, h.1, h.2⟩ else none

def yenOf (m : Money) : Int := m.val

theorem unitPrice_isSafeYen (u : UnitPrice) : isSafeYen u.val := by
  have hl := u.hLower
  have hu := u.hUpper
  simp only [isSafeYen, MIN_SAFE_YEN, MAX_SAFE_YEN, MAX_UNIT_PRICE] at *
  omega

def moneyFromUnitPrice (u : UnitPrice) : Money := ⟨u.val, unitPrice_isSafeYen u⟩

def addMoney (a b : Money) : Option Money := parseMoney (a.val + b.val)

/- JavaScript の BigInt 除算は 0 方向への切り捨てなので、負数で -∞ 方向になる `/` は使えない。 -/
def mulDivTrunc (m : Money) (f : DecimalFactor) (extraScale : Nat) : Int :=
  Int.tdiv (m.val * f.digits) ((10 : Int) ^ (f.scale + extraScale))

def multiplyMoney (m : Money) (q : DecimalFactor) : Option Money :=
  parseMoney (mulDivTrunc m q 0)

theorem lineProduct_bounds (u : UnitPrice) (q : LineQuantity) :
    0 ≤ u.val * q.val ∧ u.val * q.val ≤ MAX_UNIT_PRICE * MAX_LINE_QUANTITY := by
  have hq : 0 ≤ q.val := Int.le_trans (by decide) q.hLower
  exact ⟨Int.mul_nonneg u.hLower hq, Int.mul_le_mul u.hUpper q.hUpper hq (by decide)⟩

theorem lineProduct_isSafeYen (u : UnitPrice) (q : LineQuantity) :
    isSafeYen (u.val * q.val) := by
  have h := lineProduct_bounds u q
  simp only [isSafeYen, MIN_SAFE_YEN, MAX_SAFE_YEN, MAX_UNIT_PRICE, MAX_LINE_QUANTITY] at *
  omega

def lineAmount (u : UnitPrice) (q : LineQuantity) : Money :=
  ⟨u.val * q.val, lineProduct_isSafeYen u q⟩

def sumMoney (xs : List Money) : Option Money :=
  xs.foldlM (fun acc x => addMoney acc x) zeroMoney

theorem parseMoney_isSome_iff : ∀ n : Int, (parseMoney n).isSome = true ↔ isSafeYen n := by
  intro n
  unfold parseMoney
  split <;> simp_all

theorem parseMoney_val : ∀ (n : Int) (m : Money), parseMoney n = some m → m.val = n := by
  intro n m h
  unfold parseMoney at h
  split at h
  · cases h
    rfl
  · cases h

theorem parseMoney_of_safe (n : Int) (h : isSafeYen n) : parseMoney n = some ⟨n, h⟩ :=
  dite_eq_left h

theorem parseMoney_of_not_safe (n : Int) (h : ¬isSafeYen n) : parseMoney n = none :=
  dite_eq_right h

theorem parseMoney_self (m : Money) : parseMoney m.val = some m :=
  parseMoney_of_safe m.val m.hSafe

theorem moneyFromUnitPrice_eq_parseMoney :
    ∀ u : UnitPrice, parseMoney u.val = some (moneyFromUnitPrice u) :=
  fun u => parseMoney_of_safe u.val (unitPrice_isSafeYen u)

theorem addMoney_comm : ∀ a b : Money, addMoney a b = addMoney b a := by
  intro a b
  unfold addMoney
  rw [Int.add_comm]

theorem addMoney_zero_left : ∀ m : Money, addMoney zeroMoney m = some m := by
  intro m
  unfold addMoney zeroMoney
  rw [Int.zero_add]
  exact parseMoney_self m

theorem addMoney_zero_right : ∀ m : Money, addMoney m zeroMoney = some m := by
  intro m
  rw [addMoney_comm]
  exact addMoney_zero_left m

theorem lineAmount_eq_multiplyMoney :
    ∀ (u : UnitPrice) (q : LineQuantity),
      multiplyMoney (moneyFromUnitPrice u) { digits := q.val, scale := 0 } =
        some (lineAmount u q) := by
  intro u q
  have h : mulDivTrunc (moneyFromUnitPrice u) { digits := q.val, scale := 0 } 0 =
      u.val * q.val := by
    simp [mulDivTrunc, moneyFromUnitPrice]
  unfold multiplyMoney
  rw [h]
  exact parseMoney_of_safe _ (lineProduct_isSafeYen u q)

theorem lineAmount_bounds :
    ∀ (u : UnitPrice) (q : LineQuantity),
      0 ≤ (lineAmount u q).val ∧ (lineAmount u q).val ≤ MAX_UNIT_PRICE * MAX_LINE_QUANTITY :=
  lineProduct_bounds

theorem mulDivTrunc_neg_amount :
    ∀ (m : Money) (hm : isSafeYen (-m.val)) (f : DecimalFactor) (e : Nat),
      mulDivTrunc ⟨-m.val, hm⟩ f e = -(mulDivTrunc m f e) := by
  intro m hm f e
  simp only [mulDivTrunc, Int.neg_mul, Int.neg_tdiv]

theorem mulDivTrunc_neg_factor :
    ∀ (m : Money) (f : DecimalFactor) (e : Nat),
      mulDivTrunc m { digits := -f.digits, scale := f.scale } e = -(mulDivTrunc m f e) := by
  intro m f e
  simp only [mulDivTrunc, Int.mul_neg, Int.neg_tdiv]

theorem natAbs_mulDivTrunc (m : Money) (f : DecimalFactor) (e : Nat) :
    (mulDivTrunc m f e).natAbs = (m.val * f.digits).natAbs / 10 ^ (f.scale + e) := by
  unfold mulDivTrunc
  rw [Int.natAbs_tdiv, Int.natAbs_pow]
  rfl

theorem mulDivTrunc_abs_le_exact :
    ∀ (m : Money) (f : DecimalFactor) (e : Nat),
      (mulDivTrunc m f e).natAbs * (10 ^ (f.scale + e)) ≤ (m.val * f.digits).natAbs := by
  intro m f e
  rw [natAbs_mulDivTrunc]
  exact Nat.div_mul_le_self _ _

theorem mulDivTrunc_error_lt_unit :
    ∀ (m : Money) (f : DecimalFactor) (e : Nat),
      (m.val * f.digits).natAbs <
        ((mulDivTrunc m f e).natAbs + 1) * (10 ^ (f.scale + e)) := by
  intro m f e
  rw [natAbs_mulDivTrunc]
  rw [Nat.mul_comm]
  exact Nat.lt_mul_div_succ _ (Nat.pow_pos (by decide))

theorem foldlM_addMoney_val (xs : List Money) :
    ∀ (acc s : Money), xs.foldlM (fun acc x => addMoney acc x) acc = some s →
      s.val = acc.val + (xs.map Money.val).sum := by
  induction xs with
  | nil =>
    intro acc s h
    simp only [List.foldlM_nil, Option.pure_def, Option.some.injEq] at h
    simp [h]
  | cons x xs ih =>
    intro acc s h
    simp only [List.foldlM_cons, Option.bind_eq_bind, Option.bind_eq_some_iff] at h
    obtain ⟨next, hAdd, hRest⟩ := h
    have hNext := parseMoney_val _ _ hAdd
    have hSum := ih next s hRest
    simp only [List.map_cons, List.sum_cons]
    omega

theorem sumMoney_val_of_some :
    ∀ (xs : List Money) (s : Money), sumMoney xs = some s → s.val = (xs.map Money.val).sum := by
  intro xs s h
  have hSum := foldlM_addMoney_val xs zeroMoney s h
  simpa [zeroMoney] using hSum

theorem foldlM_addMoney_isSome (bound : Int) (xs : List Money) :
    ∀ acc : Money, 0 ≤ acc.val → (∀ x ∈ xs, 0 ≤ x.val ∧ x.val ≤ bound) →
      acc.val + xs.length * bound ≤ MAX_SAFE_YEN →
      ∃ s : Money, xs.foldlM (fun acc x => addMoney acc x) acc = some s ∧
        0 ≤ s.val ∧ s.val ≤ acc.val + xs.length * bound := by
  induction xs with
  | nil =>
    intro acc hAcc _ _
    exact ⟨acc, rfl, hAcc, by simp⟩
  | cons x xs ih =>
    intro acc hAcc hAll hMax
    have hx := hAll x List.mem_cons_self
    have hLen : 0 ≤ (xs.length : Int) * bound :=
      Int.mul_nonneg (Int.natCast_nonneg _) (Int.le_trans hx.1 hx.2)
    have hSplit : ((x :: xs).length : Int) * bound = xs.length * bound + bound := by
      rw [List.length_cons, Int.natCast_add, Int.add_mul]
      simp
    rw [hSplit] at hMax ⊢
    have hSafe : isSafeYen (acc.val + x.val) := by
      simp only [isSafeYen, MIN_SAFE_YEN, MAX_SAFE_YEN] at *
      omega
    obtain ⟨s, hs, hNonneg, hUpper⟩ := ih ⟨acc.val + x.val, hSafe⟩
      (by simp only; omega)
      (fun y hy => hAll y (List.mem_cons_of_mem _ hy))
      (by simp only; omega)
    refine ⟨s, ?_, hNonneg, by simp only at hUpper; omega⟩
    rw [List.foldlM_cons, addMoney, parseMoney_of_safe _ hSafe]
    exact hs

theorem sumMoney_isSome_of_bounded (bound : Int) (xs : List Money)
    (hAll : ∀ x ∈ xs, 0 ≤ x.val ∧ x.val ≤ bound) (hMax : xs.length * bound ≤ MAX_SAFE_YEN) :
    ∃ s : Money, sumMoney xs = some s ∧ 0 ≤ s.val ∧ s.val ≤ xs.length * bound := by
  have h := foldlM_addMoney_isSome bound xs zeroMoney (by decide) hAll
    (by simpa [zeroMoney] using hMax)
  simpa [sumMoney, zeroMoney] using h

end Keel.Money
