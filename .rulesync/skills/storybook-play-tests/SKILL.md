---
name: storybook-play-tests
description: >-
  Conventions for Storybook `play` tests in repos that use Storybook: which
  behaviors to assert (component-prescribed defaults, controlled value and
  onChange wiring, our own interactive logic) and which to skip (render smoke,
  event passthrough, platform or library guarantees, consumer overrides). Use
  when writing, reviewing or auditing a `play` function in a *.stories.* file.
  Does not apply to repos without Storybook.
targets:
  - '*'
---
# Storybook play tests

These extend the Testing rules for Storybook `play` functions. A play test earns its place only if it would catch a bug in **our** component that no other coverage already catches. Follow the repo's own Storybook conventions where it has them.

## The free smoke test

When the repo runs the Storybook test-runner, every story is already a smoke test: the runner mounts it, and a render-time throw fails it. That coverage is real and costs nothing. A `play` that only asserts "something rendered" adds nothing, so a render-only story (no `play`) is the right way to cover "this renders".

## The question

_Does this assertion exercise behavior our component prescribes, or something the framework, a library, the platform or the consumer already guarantees?_ If it would pass for any reasonable component wired the same way, it is not ours to test.

## Do not test

- **Render or existence smoke.** "It renders", "the text I passed appears". The story already smoke-renders. Delete the `play` and keep the story.
- **Event passthrough.** Clicking a button calls the `onClick` you passed. That is React and the DOM.
- **Platform guarantees.** `disabled` blocks interaction, `readOnly` makes a field read-only, `<a href>` navigates.
- **Library behavior.** That a dialog library opens a dialog, a toast library shows a toast, a form library submits values, a table library sorts. Wrapping a library does not make its behavior ours.
- **Consumer overrides.** Passing an arbitrary `className` or style and asserting it renders.
- **That a control has a name.** The accessibility check on the component's individual story fails a button or field with none.
- **Uncontrolled passthrough.** `defaultValue` landing in the native field.
- **Redundant cases.** An existing play already fails on the same bug.

## Do test

- **Prescribed defaults and derived state.** Behavior the component turns on by itself: a table sortable and paginated by default, a cell that turns red because its value is negative.
- **Props whose behavior we implement.** `loading` disables the trigger and shows a spinner, `multiple` shows an "N selected" count, `error` sets `aria-invalid` and renders the message, a disabled tab does not switch panels.
- **Controlled wiring.** Typing or selecting drives `value` through `onChange` and the displayed value reflects it.
- **Our own interactive logic.** A password show and hide toggle, a search clear button, input formatting, keyboard navigation that skips disabled options.
- **Overridable defaults turned off.** `sortable={false}` removes the controls. The exclusion is a decision we own.

## Where the interaction belongs

Every interaction a component owns is a play test. A play replays in the canvas whenever
someone views the story, so it runs on an individual story, never on the gallery. The
clipboard, storage, timers and real pointer gestures all run in the browser the play
runs in; a play that mutates shared state puts it back in its last step. A component
test outside Storybook (Testing Library, Playwright CT) is rare and only for what a play
cannot reach.

## Two kinds of story

- **Gallery.** One `Gallery` per component: every variant and state, each with a glance
  caption, `tags: ['!autodocs']`, `parameters: { a11y: { test: 'off' } }`, no play. Only
  visually distinct things; no controlled versus uncontrolled.
- **Individual.** One element each, a domain-specific `data-testid` through the
  component's `testId` prop, a play for the interaction it owns, a11y on. Form components
  get `Controlled` and `Uncontrolled` stories instead of a generic default, with errors
  from validation state, never a hardcoded message on a field that has a value.
- **No story-local wrapper components or factories.** Write the real component inline in
  `render`; a stateful demo is `render: function Render() { const [x, setX] = useState(); return <Real ... /> }`.
  Stories are the usage guide; an abstraction teaches the wrong thing.

## Writing the play

- Wrap each behavior in `step("plain-language description", async () => { ... })`, one step per behavior.
- Find each element by its test id (`getByTestId`), never by its role, label, text or class, as Selectors in the `writing-tests` skill says.
- Assert observable behavior on the element found: rendered text, `aria-*`, and for our design tokens the computed style (`getComputedStyle`), never that a class is there.
- If nothing is left after removing the non-ours assertions, delete the `play`.

## Audit checklist

- [ ] Every assertion exercises behavior we prescribe.
- [ ] It fails when the behavior it covers is broken or removed (watched, not reasoned).
- [ ] No existing play already covers the same bug.
- [ ] Every element is found by its test id, and every style check reads the computed value.
- [ ] Each behavior is wrapped in a labeled `step`.
- [ ] The story is not better served as render-only.

Story names, step names and comments follow the Writing style rules.
