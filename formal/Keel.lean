import Keel.Access
import Keel.B2bDomain
import Keel.Idempotency
import Keel.Money
import Keel.PaginationHttp
import Keel.QaVerdict
import Keel.Tax

namespace Keel

def formalSchemaVersion : Nat := 1

theorem formalSchemaVersion_pos : 0 < formalSchemaVersion := by
  decide

end Keel
