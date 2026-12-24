import TasksTable from "@/components/TasksTable";

export default function Page() {
  return (
    <div className="console-page">
      <div className="console-page-heading compact">
        <div>
          <h1>Activity</h1>
        </div>
      </div>
      <TasksTable />
    </div>
  );
}
