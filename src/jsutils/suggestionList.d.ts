type Candidate = string | { readonly name: string };
export default function suggestionList(
  input: string,
  options:
    | ReadonlyArray<Candidate>
    | ((add: (candidate: Candidate) => void) => void),
): Array<string>;
