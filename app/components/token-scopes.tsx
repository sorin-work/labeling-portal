import { API_SCOPES, SCOPE_ORDER } from '~/domain/api-scopes';

/** What a new token may do, one tick each, with reading alone ticked at first. */
export function TokenScopes() {
  return (
    <fieldset className="text-sm">
      <legend className="mb-1 text-slate-600">What it may do</legend>
      <div className="space-y-2">
        {SCOPE_ORDER.map((scope) => {
          const { name, label, explains } = API_SCOPES[scope];
          return (
            <div key={scope} className="flex items-start gap-2">
              <input
                type="checkbox"
                id={`scope-${name}`}
                name="scope"
                value={name}
                defaultChecked={scope === 'READ'}
                aria-describedby={`scope-${name}-explains`}
                className="mt-1"
              />
              <div className="min-w-0">
                <label htmlFor={`scope-${name}`} className="font-medium">
                  {label}
                </label>
                <p id={`scope-${name}-explains`} className="text-slate-600">
                  {explains}
                </p>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-slate-600">
        Tick only what the script needs: whoever finds the token can do the same. None of them lets
        a script label or review.
      </p>
    </fieldset>
  );
}
