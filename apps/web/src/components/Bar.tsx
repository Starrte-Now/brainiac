import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/react/progress";

/** How much of something is done, as a thin line that fills. */
export function Bar({
  value,
  max,
  label,
}: {
  readonly value: number;
  readonly max: number;
  readonly label: string;
}) {
  return (
    <Progress className="progress-bar" value={value} max={max} aria-label={label}>
      <ProgressTrack>
        <ProgressIndicator />
      </ProgressTrack>
    </Progress>
  );
}
