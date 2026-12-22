-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Does an action have a condition? 'fact=value': the fact has that value. 'fact!=value': it does not.
CREATE OR REPLACE FUNCTION ag_has AS (facts, c) -> if(position(c, '!=') > 0,
  NOT has(facts[substring(c, 1, position(c, '!=') - 1)], substring(c, position(c, '!=') + 2)),
  has(facts[substring(c, 1, position(c, '=') - 1)], substring(c, position(c, '=') + 1)))
