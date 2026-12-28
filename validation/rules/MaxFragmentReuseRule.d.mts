/** @category Validation Rules */
import type { ASTVisitor } from "../../language/visitor.mjs";
import type { ValidationContext } from "../ValidationContext.mjs";
/**
 * Limits the work of expanding named fragments in one operation.
 * The first use of each fragment is free. Reusing a fragment repeats its
 * nested spreads, even when the fields merge.
 *
 * Each selection and directive counts as one unit. Add one unit for each
 * argument to `@skip`, `@include` or `@defer` and for each value node in
 * field and fragment arguments.
 * @param context - The validation context used while checking the document.
 * @returns A visitor that reports each operation exceeding the limit.
 * @example
 * ```ts
 * import { buildSchema, MaxFragmentReuseRule, parse, validate } from 'graphql';
 *
 * const schema = buildSchema('type Query { name: String }');
 * const document = parse(`
 *   { ...Name ...Name }
 *   fragment Name on Query { name }
 * `);
 * const errors = validate(schema, document, [MaxFragmentReuseRule], {
 *   maxFragmentReuseWork: 0,
 * });
 * errors[0].message; // => 'Maximum fragment reuse exceeded'
 * ```
 */
export declare function MaxFragmentReuseRule(context: ValidationContext): ASTVisitor;
