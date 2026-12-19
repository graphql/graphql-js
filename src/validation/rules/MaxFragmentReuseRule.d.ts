import { ASTVisitor } from '../../language/visitor';
import { ValidationContext } from '../ValidationContext';

/**
 * Limits the work of expanding named fragments in one operation.
 * The first use of each fragment is free. Reusing a fragment repeats its
 * nested spreads, even when the fields merge.
 *
 * Each selection and directive counts as one unit. Add one unit for each
 * argument to `@skip` or `@include` and for each value node in field arguments.
 */
export function MaxFragmentReuseRule(context: ValidationContext): ASTVisitor;
