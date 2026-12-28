import { didYouMean } from "../../jsutils/didYouMean.mjs";
import { enumerableKeys } from "../../jsutils/enumerableKeys.mjs";
import { naturalCompare } from "../../jsutils/naturalCompare.mjs";
import { suggestionList, withSuggestionBudget, } from "../../jsutils/suggestionList.mjs";
import { GraphQLError } from "../../error/GraphQLError.mjs";
import { isAbstractType, isInterfaceType, isObjectType, } from "../../type/definition.mjs";
export function FieldsOnCorrectTypeRule(context) {
    return {
        Field(node) {
            const type = context.getParentType();
            if (type) {
                const fieldDef = context.getFieldDef();
                if (!fieldDef) {
                    const schema = context.getSchema();
                    const fieldName = node.name.value;
                    const suggestion = context.hideSuggestions
                        ? ''
                        : getFieldSuggestion(schema, type, fieldName, context.suggestionBudget);
                    context.reportError(new GraphQLError(`Cannot query field "${fieldName}" on type "${type}".` +
                        suggestion, { nodes: node }));
                }
            }
        },
    };
}
function getFieldSuggestion(schema, type, fieldName, budget) {
    const suggestedTypes = withSuggestionBudget(budget, () => getSuggestedTypeNames(schema, type, fieldName, budget));
    if (suggestedTypes.length > 0) {
        return didYouMean('to use an inline fragment on', suggestedTypes);
    }
    return budget.exhausted
        ? ''
        : didYouMean(getSuggestedFieldNames(type, fieldName, budget));
}
function getSuggestedTypeNames(schema, type, fieldName, budget) {
    if (!isAbstractType(type)) {
        return [];
    }
    const suggestedTypes = new Set();
    const usageCount = Object.create(null);
    budget.spend(1 + fieldName.length);
    for (const possibleType of schema.getPossibleTypes(type)) {
        budget.spend(1 + possibleType.name.length);
        if (possibleType.getFields()[fieldName] == null) {
            continue;
        }
        suggestedTypes.add(possibleType);
        usageCount[possibleType.name] = 1;
        for (const possibleInterface of possibleType.getInterfaces()) {
            budget.spend(1 + possibleInterface.name.length);
            if (possibleInterface.getFields()[fieldName] == null) {
                continue;
            }
            suggestedTypes.add(possibleInterface);
            usageCount[possibleInterface.name] =
                (usageCount[possibleInterface.name] ?? 0) + 1;
        }
    }
    return [...suggestedTypes]
        .sort((typeA, typeB) => {
        budget.spend(1 + typeA.name.length + typeB.name.length);
        const usageCountDiff = usageCount[typeB.name] - usageCount[typeA.name];
        if (usageCountDiff !== 0) {
            return usageCountDiff;
        }
        if (isInterfaceType(typeA) && schema.isSubType(typeA, typeB)) {
            return -1;
        }
        if (isInterfaceType(typeB) && schema.isSubType(typeB, typeA)) {
            return 1;
        }
        return naturalCompare(typeA.name, typeB.name);
    })
        .map((x) => x.name);
}
function getSuggestedFieldNames(type, fieldName, budget) {
    if (isObjectType(type) || isInterfaceType(type)) {
        const possibleFieldNames = enumerableKeys(type.getFields());
        return suggestionList(fieldName, possibleFieldNames, budget);
    }
    return [];
}
//# sourceMappingURL=FieldsOnCorrectTypeRule.mjs.map