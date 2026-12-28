import { concatIterables } from "../../jsutils/concatIterables.mjs";
import { didYouMean } from "../../jsutils/didYouMean.mjs";
import { enumerableKeys } from "../../jsutils/enumerableKeys.mjs";
import { suggestionList } from "../../jsutils/suggestionList.mjs";
import { GraphQLError } from "../../error/GraphQLError.mjs";
import { isTypeDefinitionNode, isTypeSystemDefinitionNode, isTypeSystemExtensionNode, } from "../../language/predicates.mjs";
import { introspectionTypes } from "../../type/introspection.mjs";
import { specifiedScalarTypes } from "../../type/scalars.mjs";
export function KnownTypeNamesRule(context) {
    const { definitions } = context.getDocument();
    const existingTypesMap = context.getSchema()?.getTypeMap() ?? {};
    let definedTypeNames;
    return {
        NamedType(node, _1, parent, _2, ancestors) {
            const typeName = node.name.value;
            if (!Object.hasOwn(existingTypesMap, typeName) &&
                !(definedTypeNames ??= new Set(definitions.filter(isTypeDefinitionNode).map((def) => def.name.value))).has(typeName)) {
                const definitionNode = ancestors[2] ?? parent;
                const isSDL = definitionNode != null && isSDLNode(definitionNode);
                if (isSDL && standardTypeNames.has(typeName)) {
                    return;
                }
                let suggestion = '';
                if (!context.hideSuggestions) {
                    suggestion = didYouMean(suggestionList(typeName, concatIterables(isSDL ? standardTypeNames : [], enumerableKeys(existingTypesMap), definedTypeNames), context.suggestionBudget));
                }
                context.reportError(new GraphQLError(`Unknown type "${typeName}".` + suggestion, {
                    nodes: node,
                }));
            }
        },
    };
}
const standardTypeNames = new Set([...specifiedScalarTypes, ...introspectionTypes].map((type) => type.name));
function isSDLNode(value) {
    return ('kind' in value &&
        (isTypeSystemDefinitionNode(value) || isTypeSystemExtensionNode(value)));
}
//# sourceMappingURL=KnownTypeNamesRule.mjs.map