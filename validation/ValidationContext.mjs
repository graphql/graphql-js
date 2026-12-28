import { memoize1 } from "../jsutils/memoize1.mjs";
import { SetMap } from "../jsutils/SetMap.mjs";
import { SuggestionBudget } from "../jsutils/suggestionList.mjs";
import { Kind } from "../language/kinds.mjs";
import { visit } from "../language/visitor.mjs";
import { TypeInfo, visitWithTypeInfo } from "../utilities/TypeInfo.mjs";
import { validationAbortedError } from "./validationAbortedError.mjs";
export class ASTValidationContext {
    constructor(ast, onError) {
        this._remainingFragmentWork = 50_000;
        this._suggestionBudget = new SuggestionBudget();
        this._ast = ast;
        this._fragments = undefined;
        this._fragmentSpreads = new Map();
        this._onError = onError;
    }
    get [Symbol.toStringTag]() {
        return 'ASTValidationContext';
    }
    get suggestionBudget() {
        return this._suggestionBudget;
    }
    reportError(error) {
        this._onError(error);
    }
    getDocument() {
        return this._ast;
    }
    getFragment(name) {
        let fragments;
        if (this._fragments) {
            fragments = this._fragments;
        }
        else {
            fragments = Object.create(null);
            for (const defNode of this.getDocument().definitions) {
                if (defNode.kind === Kind.FRAGMENT_DEFINITION) {
                    fragments[defNode.name.value] = defNode;
                }
            }
            this._fragments = fragments;
        }
        return fragments[name];
    }
    getFragmentSpreads(node) {
        let spreads = this._fragmentSpreads.get(node);
        if (!spreads) {
            spreads = [];
            const setsToVisit = [node];
            let set;
            while ((set = setsToVisit.pop())) {
                for (const selection of set.selections) {
                    if (selection.kind === Kind.FRAGMENT_SPREAD) {
                        spreads.push(selection);
                    }
                    else if (selection.selectionSet) {
                        setsToVisit.push(selection.selectionSet);
                    }
                }
            }
            this._fragmentSpreads.set(node, spreads);
        }
        return spreads;
    }
    getRecursivelyReferencedFragments(operation) {
        const spreads = this.getFragmentSpreads(operation.selectionSet);
        return this._getReferencedFragments(getDirectFragmentNames(spreads), this);
    }
    getRecursivelyReferencedFragmentsForOperations(operations) {
        const names = new Set();
        for (const node of operations ?? this.getDocument().definitions) {
            if (node.kind === Kind.OPERATION_DEFINITION) {
                addFragmentNames(names, this.getFragmentSpreads(node.selectionSet));
            }
        }
        return this._getReferencedFragments(names, operations ? this : undefined);
    }
    spendFragmentWork(items) {
        const size = 'length' in items ? items.length : items.size;
        if (size === 0) {
            return;
        }
        const visited = (this._visitedFragmentCollections ??= new WeakSet());
        if (!visited.has(items)) {
            visited.add(items);
            return;
        }
        this._remainingFragmentWork -= size;
        if (this._remainingFragmentWork < 0) {
            throw validationAbortedError;
        }
    }
    _getReferencedFragments(fragmentNames, budget) {
        const cache = (this._recursivelyReferencedFragments ??= new SetMap());
        const cached = cache.get(fragmentNames);
        if (cached) {
            return cached;
        }
        const fragments = [];
        const collectedNames = new Set(fragmentNames);
        for (const fragName of collectedNames) {
            const fragment = this.getFragment(fragName);
            if (!fragment) {
                continue;
            }
            fragments.push(fragment);
            const spreads = this.getFragmentSpreads(fragment.selectionSet);
            addFragmentNames(collectedNames, spreads, budget);
        }
        cache.set(fragmentNames, fragments);
        return fragments;
    }
}
function addFragmentNames(names, spreads, budget) {
    if (spreads.length === 1) {
        budget?.spendFragmentWork(spreads);
        names.add(spreads[0].name.value);
    }
    else if (spreads.length > 1) {
        const direct = getDirectFragmentNames(spreads);
        budget?.spendFragmentWork(direct);
        for (const name of direct) {
            names.add(name);
        }
    }
}
const getDirectFragmentNames = memoize1((spreads) => {
    const names = new Set();
    for (const { name } of spreads) {
        names.add(name.value);
    }
    return names;
});
export class SDLValidationContext extends ASTValidationContext {
    constructor(ast, schema, onError, hideSuggestions = false) {
        super(ast, onError);
        this._schema = schema;
        this._hideSuggestions = hideSuggestions;
    }
    get hideSuggestions() {
        return this._hideSuggestions;
    }
    get [Symbol.toStringTag]() {
        return 'SDLValidationContext';
    }
    getSchema() {
        return this._schema;
    }
}
export class ValidationContext extends ASTValidationContext {
    constructor(schema, ast, typeInfo, onError, hideSuggestionsOrOptions) {
        const options = typeof hideSuggestionsOrOptions === 'boolean'
            ? { hideSuggestions: hideSuggestionsOrOptions }
            : (hideSuggestionsOrOptions ?? {});
        const { hideSuggestions, allowEmptySelectionSets } = options;
        super(ast, onError);
        this._schema = schema;
        this._typeInfo = typeInfo;
        this._variableUsages = new Map();
        this._hideSuggestions = hideSuggestions ?? false;
        this._allowEmptySelectionSets = allowEmptySelectionSets ?? true;
        this._maxFragmentReuseWork = options.maxFragmentReuseWork ?? 50_000;
    }
    get [Symbol.toStringTag]() {
        return 'ValidationContext';
    }
    get hideSuggestions() {
        return this._hideSuggestions;
    }
    get maxFragmentReuseWork() {
        return this._maxFragmentReuseWork;
    }
    get allowEmptySelectionSets() {
        return this._allowEmptySelectionSets;
    }
    getSchema() {
        return this._schema;
    }
    getVariableUsages(node) {
        let usages = this._variableUsages.get(node);
        if (!usages) {
            const newUsages = [];
            const typeInfo = new TypeInfo(this._schema, undefined, this._typeInfo.getFragmentSignatureByName());
            const fragmentDefinition = node.kind === Kind.FRAGMENT_DEFINITION ? node : undefined;
            let isObjectField = false;
            visit(node, visitWithTypeInfo(typeInfo, {
                VariableDefinition: () => false,
                ObjectField(field) {
                    isObjectField = field.value.kind === Kind.VARIABLE;
                },
                Variable(variable) {
                    let fragmentVariableDefinition;
                    if (fragmentDefinition) {
                        const fragmentSignature = typeInfo.getFragmentSignatureByName()(fragmentDefinition.name.value);
                        fragmentVariableDefinition =
                            fragmentSignature?.variableDefinitions.get(variable.name.value);
                    }
                    newUsages.push({
                        node: variable,
                        type: typeInfo.getInputType(),
                        parentType: typeInfo.getParentInputType(),
                        isObjectField,
                        defaultValue: typeInfo.getDefaultValue(),
                        fragmentVariableDefinition,
                    });
                    isObjectField = false;
                },
            }));
            usages = newUsages;
            this._variableUsages.set(node, usages);
        }
        return usages;
    }
    getRecursiveVariableUsages(operation) {
        if (this.getFragmentSpreads(operation.selectionSet).length === 0) {
            return this.getVariableUsages(operation);
        }
        this._recursiveVariableUsages ??= new Map();
        const cache = this._recursiveVariableUsages;
        let usages = cache.get(operation);
        if (!usages) {
            const fragments = this.getRecursivelyReferencedFragments(operation);
            let fragmentUsages = cache.get(fragments);
            if (!fragmentUsages) {
                this.spendFragmentWork(fragments);
                fragmentUsages = fragments.flatMap((frag) => {
                    const localUsages = this.getVariableUsages(frag);
                    this.spendFragmentWork(localUsages);
                    return localUsages;
                });
                cache.set(fragments, fragmentUsages);
            }
            this.spendFragmentWork(fragmentUsages);
            usages = this.getVariableUsages(operation);
            if (fragmentUsages.length > 0) {
                usages =
                    usages.length === 0 ? fragmentUsages : usages.concat(fragmentUsages);
            }
            cache.set(operation, usages);
        }
        return usages;
    }
    getType() {
        return this._typeInfo.getType();
    }
    getParentType() {
        return this._typeInfo.getParentType();
    }
    getInputType() {
        return this._typeInfo.getInputType();
    }
    getParentInputType() {
        return this._typeInfo.getParentInputType();
    }
    getFieldDef() {
        return this._typeInfo.getFieldDef();
    }
    getDirective() {
        return this._typeInfo.getDirective();
    }
    getArgument() {
        return this._typeInfo.getArgument();
    }
    getFragmentSignature() {
        return this._typeInfo.getFragmentSignature();
    }
    getFragmentSignatureByName() {
        return this._typeInfo.getFragmentSignatureByName();
    }
    getEnumValue() {
        return this._typeInfo.getEnumValue();
    }
}
//# sourceMappingURL=ValidationContext.mjs.map