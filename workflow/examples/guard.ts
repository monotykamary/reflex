// The model is loaded only with --model. The emitted decision is bundled into QuickJS.
export default function model({fun, bool, nat}: typeof import('gdp-wired')) {
  const decision = fun('review before submission')
    .inputs({reviewed: bool, attempts: nat})
    .returns(({reviewed, attempts}) => ({submit: reviewed.and(attempts.eq(0))}))
  return {decision, laws: [
    decision.law('unreviewed forms stay unsent', ({reviewed}) => [reviewed.not()], ({submit}) => submit.not()),
    decision.law('never repeat submission', ({attempts}) => [attempts.gt(0)], ({submit}) => submit.not()),
  ]}
}
