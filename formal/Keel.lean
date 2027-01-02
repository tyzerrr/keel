import Keel.Money
import Keel.Tax

namespace Keel

def formalSchemaVersion : Nat := 1

theorem formalSchemaVersion_pos : 0 < formalSchemaVersion := by
  decide

end Keel
