/**
 * GitHub's manifest flow only accepts the manifest as a form POST from the browser,
 * so the page leaves for GitHub here. Kept apart so tests can replace it.
 */
export function submitManifest(action: string, manifest: string) {
  const form = document.createElement('form')
  form.method = 'post'
  form.action = action
  const field = document.createElement('input')
  field.type = 'hidden'
  field.name = 'manifest'
  field.value = manifest
  form.appendChild(field)
  document.body.appendChild(form)
  form.submit()
}
