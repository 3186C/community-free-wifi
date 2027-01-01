
const API_ORIGIN = "https://sandbox.safaricom.co.ke";

function normalizePhone(value) {
  let phone = String(value || "").replace(/\s+/g, "");

  if (phone.startsWith("+254")) phone = phone.slice(1);
  if (phone.startsWith("0")) phone = "254" + phone.slice(1);

  if (!/^254(7|1)\d{8}$/.test(phone)) {
    throw new Error("Enter a valid Kenyan mobile number.");
  }

  return phone;
}

function darajaTimestamp() {
  const date = new Date(Date.now() + 3 * 60 * 60 * 1000);
  return date.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
}

async function getAccessToken(env) {
  const credentials = btoa(
    env.MPESA_CONSUMER_KEY + ":" + env.MPESA_CONSUMER_SECRET
  );

  const response = await fetch(
    API_ORIGIN + "/oauth/v1/generate?grant_type=client_credentials",
    {
      headers: {
        Authorization: "Basic " + credentials
      }
    }
  );

  const result = await response.json();

  if (!response.ok || !result.access_token) {
    throw new Error("Daraja authentication failed.");
  }

  return result.access_token;
}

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
        const phone = normalizePhone(body.phone);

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
      } catch (error) {
        return respond({
          status: "error",
          message: error.message || "Registration failed."
        }, 400);
      }
    }

    // Create a pending record and request an STK Push.
    if (url.pathname === "/api/payment/create" && request.method === "POST") {
      let paymentId;

      try {
        const body = await request.json();
        const phone = normalizePhone(body.phone);
        const packageId = Number(body.package_id);

        const customer = await env.DB.prepare(
          "SELECT id FROM customers WHERE phone = ?"
        ).bind(phone).first();

        if (!customer) {
          return respond({
            status: "error",
            message: "Register your phone first."
          }, 404);
        }

        const selectedPackage = await env.DB.prepare(
          "SELECT id, name, price FROM packages WHERE id = ?"
        ).bind(packageId).first();

        if (!selectedPackage) {
          return respond({
            status: "error",
            message: "Invalid package."
          }, 400);
        }

        const inserted = await env.DB.prepare(
          `INSERT INTO payments
          (customer_id, amount, status, package_id, phone_number)
          VALUES (?, ?, 'pending', ?, ?)`
        ).bind(
          customer.id,
          selectedPackage.price,
          selectedPackage.id,
          phone
        ).run();

        paymentId = inserted.meta.last_row_id;

        const token = await getAccessToken(env);
        const timestamp = darajaTimestamp();
        const shortcode = String(env.MPESA_SHORTCODE);
        const password = btoa(
          shortcode + env.MPESA_PASSKEY + timestamp
        );

        const stkResponse = await fetch(
          API_ORIGIN + "/mpesa/stkpush/v1/processrequest",
          {
            method: "POST",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              BusinessShortCode: shortcode,
              Password: password,
              Timestamp: timestamp,
              TransactionType: "CustomerPayBillOnline",
              Amount: selectedPackage.price,
              PartyA: phone,
              PartyB: shortcode,
              PhoneNumber: phone,
              CallBackURL:
                "https://community-free-wifi.carstineo.workers.dev/api/mpesa/callback",
              AccountReference: "COMMUNITYWIFI",
              TransactionDesc: "Community WiFi " + selectedPackage.name
            })
          }
        );

        const stkResult = await stkResponse.json();

        if (
          !stkResponse.ok ||
          stkResult.ResponseCode !== "0" ||
          !stkResult.CheckoutRequestID
        ) {
          throw new Error(
            stkResult.errorMessage ||
            stkResult.ResponseDescription ||
            "Safaricom could not start the payment."
          );
        }

        await env.DB.prepare(
          `UPDATE payments
          SET merchant_request_id = ?,
              checkout_request_id = ?
          WHERE id = ?`
        ).bind(
          stkResult.MerchantRequestID || null,
          stkResult.CheckoutRequestID,
          paymentId
        ).run();

        return respond({
          status: "success",
          payment_id: paymentId,
          amount: selectedPackage.price,
          package: selectedPackage.name,
          checkout_request_id: stkResult.CheckoutRequestID,
          message: "STK Push sent. Check your phone and enter your M-Pesa PIN."
        });

      } catch (error) {
        if (paymentId) {
          await env.DB.prepare(
            "UPDATE payments SET result_desc = ? WHERE id = ?"
          ).bind(error.message, paymentId).run();
        }

        return respond({
          status: "error",
          message: error.message || "Could not start M-Pesa payment."
        }, 400);
      }
    }

    // Receive Safaricom's payment result.
    if (url.pathname === "/api/mpesa/callback" && request.method === "POST") {
      try {
        const body = await request.json();
        const callback = body?.Body?.stkCallback;

        if (!callback?.CheckoutRequestID) {
          return respond({ ResultCode: 1, ResultDesc: "Invalid callback." });
        }

        const checkoutId = callback.CheckoutRequestID;

        if (Number(callback.ResultCode) === 0) {
          const metadata = callback.CallbackMetadata?.Item || [];

          const getItem = name =>
            metadata.find(item => item.Name === name)?.Value ?? null;

          const receipt = getItem("MpesaReceiptNumber");
          const transactionDate = getItem("TransactionDate");

          await env.DB.prepare(
            `UPDATE payments
            SET status = 'paid',
                mpesa_reference = ?,
                result_code = ?,
                result_desc = ?,
                transaction_date = ?
            WHERE checkout_request_id = ?
              AND status = 'pending'`
          ).bind(
            receipt,
            String(callback.ResultCode),
            callback.ResultDesc || "Payment successful",
            transactionDate ? String(transactionDate) : null,
            checkoutId
          ).run();

        } else {
          await env.DB.prepare(
            `UPDATE payments
            SET status = 'failed',
                result_code = ?,
                result_desc = ?
            WHERE checkout_request_id = ?
              AND status = 'pending'`
          ).bind(
            String(callback.ResultCode),
            callback.ResultDesc || "Payment was not completed.",
            checkoutId
          ).run();
        }

        return respond({
          ResultCode: 0,
          ResultDesc: "Callback received."
        });

      } catch {
        return respond({
          ResultCode: 1,
          ResultDesc: "Callback processing failed."
        }, 500);
      }
    }

    return respond({
      status: "error",
      message: "Endpoint not found."
    }, 404);
  }
};
