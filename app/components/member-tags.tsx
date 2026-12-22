import { Form } from 'react-router';

import { Badge, Button, Input } from './ui';

/** The tags of one person on the Members tab, with the form to change them folded away. */
export function MemberTags({
  userId,
  name,
  tags,
}: {
  userId: string;
  name: string;
  tags: string[];
}) {
  const id = `tags-${userId}`;
  return (
    // closed again, and with the saved value, after a save
    <details key={tags.join(',')} className="mt-1 text-xs">
      <summary className="flex cursor-pointer flex-wrap items-center gap-1 text-slate-600">
        {tags.map((tag) => (
          <Badge key={tag} tone="indigo">
            {tag}
          </Badge>
        ))}
        <span className="underline decoration-dotted">
          {tags.length === 0 ? 'Add tags' : 'Change tags'}
          <span className="sr-only"> of {name}</span>
        </span>
      </summary>
      <Form method="post" className="mt-2 space-y-1">
        <input type="hidden" name="userId" value={userId} />
        <label htmlFor={id} className="block font-medium text-slate-700">
          Tags of {name}, with commas between them
        </label>
        <div className="flex max-w-md flex-wrap gap-2 sm:flex-nowrap">
          <Input
            id={id}
            name="tags"
            defaultValue={tags.join(', ')}
            placeholder="french, medical"
            aria-describedby={`${id}-hint`}
          />
          <Button name="intent" value="tags" variant="secondary">
            Save
          </Button>
        </div>
        <p id={`${id}-hint`} className="text-slate-500">
          A batch can be for the people with a tag. Annotators do not see their tags.
        </p>
      </Form>
    </details>
  );
}
