
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const headers = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "https://3186c.github.io",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };

    const respond = (data, status = 200) =>
      Response.json(data, { status, headers });

    if (request.method === "OPTIONS") {
      return new Response(null, { headers });
    }

    if (url.pathname === "/api/health") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return respond({
          status: "success",
          message: "COMMUNITY FREE WiFi database connected."
        });
      } catch {
        return respond({ status: "error", message: "Database connection failed." }, 500);
      }
    }

    if (url.pathname === "/api/packages" && request.method === "GET") {
      try {
        const result = await env.DB.prepare(
          "SELECT id, name, price, duration_minutes FROM packages ORDER BY id"
        ).all();
        return respond(result.results);
      } catch {
        return respond({ status: "error", message: "Could not load packages." }, 500);
      }
    }

    if (url.pathname === "/api/register" && request.method === "POST") {
      try {
        const body = await request.json();
        const phone = String(body.phone || "").replace(/\s+/g, "");

        if (!/^(\+254|254|0)(7|1)\d{8}$/.test(phone)) {
          return respond({
            status: "error",
            message: "Enter a valid Kenyan mobile number."
          }, 400);
        }

        await env.DB.prepare(
          "INSERT OR IGNORE INTO customers (phone) VALUES (?)"
        ).bind(phone).run();

        const customer = await env.DB.prepare(
          "SELECT id FROM customers WHERE phone = ?"
        ).bind(phone).first();

        return respond({
          status: "success",
          customer_id: customer.id,
          message: "Customer registered successfully."
        });
      } catch {
        return respond({ status: "error", message: "Registration failed." }, 500);
      }
    }

    if (url.pathname === "/api/payment/create" && request.method === "POST") {
      try {
        const body = await request.json();
        const phone = String(body.phone || "").replace(/\s+/g, "");
        const packageId = Number(body.package_id);

        if (!/^(\+254|254|0)(7|1)\d{8}$/.test(phone)) {
          return respond({ status: "error", message: "Invalid phone number." }, 400);
        }

        const customer = await env.DB.prepare(
          "SELECT id FROM customers WHERE phone = ?"
        ).bind(phone).first();

        if (!customer) {
          return respond({ status: "error", message: "Register your phone first." }, 404);
        }

        const selectedPackage = await env.DB.prepare(
          "SELECT id, price, name FROM packages WHERE id = ?"
        ).bind(packageId).first();

        if (!selectedPackage) {
          return respond({ status: "error", message: "Invalid package." }, 400);
        }

        const result = await env.DB.prepare(
          "INSERT INTO payments (customer_id, amount, status) VALUES (?, ?, 'pending')"
        ).bind(customer.id, selectedPackage.price).run();

        return respond({
          status: "success",
          payment_id: result.meta.last_row_id,
          amount: selectedPackage.price,
          package: selectedPackage.name,
          status_text: "pending",
          message: "Payment record created. Awaiting M-Pesa confirmation."
        });
      } catch {
        return respond({ status: "error", message: "Could not create payment record." }, 500);
      }
    }

    return respond({ status: "error", message: "Endpoint not found." }, 404);
  }
};
