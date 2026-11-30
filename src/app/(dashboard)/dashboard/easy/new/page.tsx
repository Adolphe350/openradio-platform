import { CreateRadioCard } from "../easy-home";

export const metadata = { title: "Create a radio – OpenRadio" };

export default async function EasyNewStationPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <div className="easy-page easy-narrow">
      <h1 className="easy-title">Create a new radio</h1>
      <p className="easy-lead">Just give it a name. You can add songs right after.</p>
      <CreateRadioCard back="/dashboard/easy/new" error={error} />
    </div>
  );
}
