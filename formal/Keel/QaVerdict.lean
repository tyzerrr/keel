namespace Keel.QaVerdict

inductive QaFailureCategory
  | check_failed
  | usage_error
  | infra_error
  | app_setup_error
  | lock_unavailable
  | guard_violation
  | interrupted
  deriving DecidableEq, Repr

inductive QaRunOutcome
  | ok
  | failed (category : QaFailureCategory)
  deriving DecidableEq, Repr

inductive QaRunCoverage
  | evaluated (total : Nat) (untestedCount : Nat) (unreadableCount : Nat)
  | unavailable
  deriving DecidableEq, Repr

structure QaReportSummary where
  outcome : QaRunOutcome
  pendingCount : Nat
  coverage : QaRunCoverage
  deriving DecidableEq, Repr

inductive QaReportVerdict
  | passed
  | passed_with_pending
  | failed
  | guard_violation
  | not_run
  deriving DecidableEq, Repr

def hasCoverageGaps (c : QaRunCoverage) : Bool :=
  match c with
  | .unavailable => true
  | .evaluated total untested unreadable => (untested != 0) || (total == 0) || (unreadable != 0)

def hasOpenPoints (r : QaReportSummary) : Bool :=
  (r.pendingCount != 0) || hasCoverageGaps r.coverage

def classifyQaReportVerdict (r : QaReportSummary) : QaReportVerdict :=
  match r.outcome with
  | .ok => if hasOpenPoints r then .passed_with_pending else .passed
  | .failed .check_failed => .failed
  | .failed .guard_violation => .guard_violation
  | .failed _ => .not_run

def allowAutoMerge (r : QaReportSummary) : Bool :=
  classifyQaReportVerdict r == .passed

theorem not_passed_when_failed_outcome :
    ∀ (r : QaReportSummary) (cat : QaFailureCategory), r.outcome = .failed cat →
      classifyQaReportVerdict r ≠ .passed ∧
        classifyQaReportVerdict r ≠ .passed_with_pending := by
  intro r cat h
  cases cat <;> simp [classifyQaReportVerdict, h]

theorem hasCoverageGaps_eq_false_iff (c : QaRunCoverage) :
    hasCoverageGaps c = false ↔ ∃ total : Nat, 0 < total ∧ c = .evaluated total 0 0 := by
  cases c with
  | unavailable => simp [hasCoverageGaps]
  | evaluated total untested unreadable =>
    simp only [hasCoverageGaps, Bool.or_eq_false_iff, bne_eq_false_iff_eq, beq_eq_false_iff_ne,
      QaRunCoverage.evaluated.injEq]
    constructor
    · rintro ⟨⟨hUntested, hTotal⟩, hUnreadable⟩
      exact ⟨total, Nat.pos_of_ne_zero hTotal, rfl, hUntested, hUnreadable⟩
    · rintro ⟨_, hPos, rfl, hUntested, hUnreadable⟩
      exact ⟨⟨hUntested, Nat.ne_of_gt hPos⟩, hUnreadable⟩

theorem passed_iff_no_open_points (r : QaReportSummary) :
    classifyQaReportVerdict r = .passed ↔ r.outcome = .ok ∧ hasOpenPoints r = false := by
  unfold classifyQaReportVerdict
  split <;> simp_all

theorem passed_iff :
    ∀ r : QaReportSummary, classifyQaReportVerdict r = .passed ↔
      (r.outcome = .ok ∧ r.pendingCount = 0 ∧
        ∃ total : Nat, 0 < total ∧ r.coverage = .evaluated total 0 0) := by
  intro r
  rw [passed_iff_no_open_points, hasOpenPoints, Bool.or_eq_false_iff, bne_eq_false_iff_eq,
    hasCoverageGaps_eq_false_iff]

theorem not_passed_when_pending :
    ∀ r : QaReportSummary, 0 < r.pendingCount → classifyQaReportVerdict r ≠ .passed := by
  intro r hPending hPassed
  exact Nat.ne_of_gt hPending ((passed_iff r).mp hPassed).2.1

theorem not_passed_when_coverage_unavailable :
    ∀ r : QaReportSummary, r.coverage = .unavailable → classifyQaReportVerdict r ≠ .passed := by
  intro r hCoverage hPassed
  obtain ⟨_, _, _, _, hEvaluated⟩ := (passed_iff r).mp hPassed
  rw [hCoverage] at hEvaluated
  cases hEvaluated

theorem evaluated_counts_of_passed (r : QaReportSummary) (tot unt unr : Nat)
    (hCoverage : r.coverage = .evaluated tot unt unr)
    (hPassed : classifyQaReportVerdict r = .passed) : 0 < tot ∧ unt = 0 ∧ unr = 0 := by
  obtain ⟨_, _, _, hPos, hEvaluated⟩ := (passed_iff r).mp hPassed
  rw [hCoverage] at hEvaluated
  cases hEvaluated
  exact ⟨hPos, rfl, rfl⟩

theorem not_passed_when_untested :
    ∀ (r : QaReportSummary) (tot unt unr : Nat), r.coverage = .evaluated tot unt unr →
      0 < unt → classifyQaReportVerdict r ≠ .passed := by
  intro r tot unt unr hCoverage hUntested hPassed
  exact Nat.ne_of_gt hUntested (evaluated_counts_of_passed r tot unt unr hCoverage hPassed).2.1

theorem not_passed_when_total_zero :
    ∀ (r : QaReportSummary) (unt unr : Nat), r.coverage = .evaluated 0 unt unr →
      classifyQaReportVerdict r ≠ .passed := by
  intro r unt unr hCoverage hPassed
  exact Nat.lt_irrefl 0 (evaluated_counts_of_passed r 0 unt unr hCoverage hPassed).1

theorem not_passed_when_unreadable :
    ∀ (r : QaReportSummary) (tot unt unr : Nat), r.coverage = .evaluated tot unt unr →
      0 < unr → classifyQaReportVerdict r ≠ .passed := by
  intro r tot unt unr hCoverage hUnreadable hPassed
  exact Nat.ne_of_gt hUnreadable (evaluated_counts_of_passed r tot unt unr hCoverage hPassed).2.2

theorem guard_violation_iff :
    ∀ r : QaReportSummary, classifyQaReportVerdict r = .guard_violation ↔
      r.outcome = .failed .guard_violation := by
  rintro ⟨outcome, pendingCount, coverage⟩
  cases outcome with
  | ok =>
    simp only [classifyQaReportVerdict]
    split <;> simp
  | failed cat => cases cat <;> simp [classifyQaReportVerdict]

theorem allowAutoMerge_sound :
    ∀ r : QaReportSummary, allowAutoMerge r = true →
      r.outcome = .ok ∧ r.pendingCount = 0 ∧
        ∃ total : Nat, 0 < total ∧ r.coverage = .evaluated total 0 0 := by
  intro r h
  exact (passed_iff r).mp (of_decide_eq_true h)

end Keel.QaVerdict
