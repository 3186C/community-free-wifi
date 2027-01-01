
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "https://3186c.github.io",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers });
    }

    if (url.pathname === "/api/health") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return Response.json({
          status: "success",
          message: "COMMUNITY FREE WiFi backend is connected to D1."
        }, { headers });
      } catch {
        return Response.json({
          status: "error",
          message: "Database connection failed."
        }, { status: 500, headers });
      }
    }

    if (url.pathname === "/api/packages" && request.method === "GET") {
      const result = await env.DB.prepare(
        "SELECT id, name, price, duration_minutes FROM packages ORDER BY id"
      ).all();

      return Response.json(result.results, { headers });
    }

    if (url.pathname === "/api/register" && request.method === "POST") {
      try {
        const body = await request.json();
        const phone = String(body.phone || "").replace(/\s+/g, "");

        if (!/^(\+254|254|0)7\d{8}$/.test(phone)) {
          return Response.json({
            status: "error",
            message: "Enter a valid Kenyan mobile number."
          }, { status: 400, headers });
        }

        await env.DB.prepare(
          "INSERT OR IGNORE INTO customers (phone) VALUES (?)"
        ).bind(phone).run();

        return Response.json({
          status: "success",
          message: "Customer registered successfully."
        }, { headers });

      } catch {
        return Response.json({
          status: "error",
          message: "Registration failed. Please try again."
        }, { status: 500, headers });
      }
    }

    return Response.json({
      status: "error",
      message: "Endpoint not found."
    }, { status: 404, headers });
  }
};
