
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      try {
        await env.DB.prepare("SELECT 1").first();

        return Response.json({
          status: "success",
          message: "COMMUNITY FREE WiFi backend is connected to D1."
        });
      } catch (error) {
        return Response.json({
          status: "error",
          message: "Database connection failed."
        }, { status: 500 });
      }
    }

    return Response.json({
      name: "COMMUNITY FREE WiFi",
      status: "online"
    });
  }
};
