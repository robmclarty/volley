/**
 * A run's contract: the items a build is judged against, in keyframes form
 * (`schema.ts`). The seat that drafts the ones the caller didn't give is
 * `run.ts`, with its prompts in `prompt.ts`.
 */
export {
  amend_item,
  compose_contract,
  CONTRACT_CAP,
  contract_item_schema,
  items_from_lines,
  make_contract,
  named_item_id,
  parse_caller_items,
  parse_items,
  print_items,
} from './schema.js';
