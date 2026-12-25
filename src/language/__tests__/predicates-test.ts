import { describe, it } from 'node:test';

import { expect } from 'chai';

import type { ASTNode } from '../ast.ts';
import { Kind } from '../kinds.ts';
import { parseValue } from '../parser.ts';
import {
  isConstValueNode,
  isDefinitionNode,
  isExecutableDefinitionNode,
  isSchemaCoordinateNode,
  isSelectionNode,
  isTypeDefinitionNode,
  isTypeExtensionNode,
  isTypeNode,
  isTypeSystemDefinitionNode,
  isTypeSystemExtensionNode,
  isValueNode,
} from '../predicates.ts';

function filterNodes(predicate: (node: ASTNode) => boolean): Array<string> {
  return Object.values(Kind).filter(
    // @ts-expect-error create node only with kind
    (kind) => predicate({ kind }),
  );
}

describe('AST node predicates', () => {
  it('isDefinitionNode', () => {
    expect(filterNodes(isDefinitionNode)).to.deep.equal([
      'DirectiveDefinition',
      'DirectiveExtension',
      'EnumTypeDefinition',
      'EnumTypeExtension',
      'FragmentDefinition',
      'InputObjectTypeDefinition',
      'InputObjectTypeExtension',
      'InterfaceTypeDefinition',
      'InterfaceTypeExtension',
      'ObjectTypeDefinition',
      'ObjectTypeExtension',
      'OperationDefinition',
      'ScalarTypeDefinition',
      'ScalarTypeExtension',
      'SchemaDefinition',
      'SchemaExtension',
      'UnionTypeDefinition',
      'UnionTypeExtension',
    ]);
  });

  it('isExecutableDefinitionNode', () => {
    expect(filterNodes(isExecutableDefinitionNode)).to.deep.equal([
      'FragmentDefinition',
      'OperationDefinition',
    ]);
  });

  it('isSelectionNode', () => {
    expect(filterNodes(isSelectionNode)).to.deep.equal([
      'Field',
      'FragmentSpread',
      'InlineFragment',
    ]);
  });

  it('isValueNode', () => {
    expect(filterNodes(isValueNode)).to.deep.equal([
      'BooleanValue',
      'EnumValue',
      'FloatValue',
      'IntValue',
      'ListValue',
      'NullValue',
      'ObjectValue',
      'StringValue',
      'Variable',
    ]);
  });

  it('isConstValueNode', () => {
    expect(isConstValueNode(parseValue('"value"'))).to.equal(true);
    expect(isConstValueNode(parseValue('$var'))).to.equal(false);

    expect(isConstValueNode(parseValue('{ field: "value" }'))).to.equal(true);
    expect(isConstValueNode(parseValue('{ field: $var }'))).to.equal(false);

    expect(isConstValueNode(parseValue('[ "value" ]'))).to.equal(true);
    expect(isConstValueNode(parseValue('[ $var ]'))).to.equal(false);

    expect(isConstValueNode(parseValue('[]'))).to.equal(true);
    expect(isConstValueNode(parseValue('{}'))).to.equal(true);

    expect(isConstValueNode(parseValue('[ "value", $var ]'))).to.equal(false);
    expect(isConstValueNode(parseValue('{ a: "value", b: $var }'))).to.equal(
      false,
    );
    expect(isConstValueNode(parseValue('[ { a: [ 1, $var ] } ]'))).to.equal(
      false,
    );
  });

  it('isTypeNode', () => {
    expect(filterNodes(isTypeNode)).to.deep.equal([
      'ListType',
      'NamedType',
      'NonNullType',
    ]);
  });

  it('isTypeSystemDefinitionNode', () => {
    expect(filterNodes(isTypeSystemDefinitionNode)).to.deep.equal([
      'DirectiveDefinition',
      'EnumTypeDefinition',
      'InputObjectTypeDefinition',
      'InterfaceTypeDefinition',
      'ObjectTypeDefinition',
      'ScalarTypeDefinition',
      'SchemaDefinition',
      'UnionTypeDefinition',
    ]);
  });

  it('isTypeDefinitionNode', () => {
    expect(filterNodes(isTypeDefinitionNode)).to.deep.equal([
      'EnumTypeDefinition',
      'InputObjectTypeDefinition',
      'InterfaceTypeDefinition',
      'ObjectTypeDefinition',
      'ScalarTypeDefinition',
      'UnionTypeDefinition',
    ]);
  });

  it('isTypeSystemExtensionNode', () => {
    expect(filterNodes(isTypeSystemExtensionNode)).to.deep.equal([
      'DirectiveExtension',
      'EnumTypeExtension',
      'InputObjectTypeExtension',
      'InterfaceTypeExtension',
      'ObjectTypeExtension',
      'ScalarTypeExtension',
      'SchemaExtension',
      'UnionTypeExtension',
    ]);
  });

  it('isTypeExtensionNode', () => {
    expect(filterNodes(isTypeExtensionNode)).to.deep.equal([
      'EnumTypeExtension',
      'InputObjectTypeExtension',
      'InterfaceTypeExtension',
      'ObjectTypeExtension',
      'ScalarTypeExtension',
      'UnionTypeExtension',
    ]);
  });

  it('isSchemaCoordinateNode', () => {
    expect(filterNodes(isSchemaCoordinateNode)).to.deep.equal([
      'ArgumentCoordinate',
      'DirectiveArgumentCoordinate',
      'DirectiveCoordinate',
      'MemberCoordinate',
      'TypeCoordinate',
    ]);
  });
});
