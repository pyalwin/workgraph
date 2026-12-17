export function GET() {
  return Response.json({ backends: [{ id: 'sdk', label: 'Hosted API', available: true }] });
}
