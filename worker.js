
const SANDBOX_API_ORIGIN = "https://sandbox.safaricom.co.ke";
const PRODUCTION_API_ORIGIN = "https://api.safaricom.co.ke";

function normalizePhone(value) {
  let phone = String(value || "").replace(/\s+/g, "");

  if (phone.startsWith("+254")) phone = phone.slice(1);
  if (phone.startsWith("0")) phone = "254" + phone.slice(1);

  if (!/^254[71]\d{8}$/.test(phone)) {
    throw new Error("Enter a valid Kenyan mobile number.");
  }

  return phone;
}

function darajaTimestamp() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());

  const get = type => parts.find(p => p.type === type).value;

  return get("year") + get("month") + get("day") +
    get("hour") + get("minute") + get("second");
}

async function readJson(response) {
  const text = await response.text();

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      "Daraja HTTP " + response.status +
      ". Server response: " +
      (text || "Empty response").slice(0, 500)
    );
  }
}

async function getAccessToken(env, apiOrigin, consumerKey, consumerSecret) {
  const credentials = btoa(
    consumerKey + ":" + consumerSecret
  );

  const response = await fetch(
    apiOrigin + "/oauth/v1/generate?grant_type=client_credentials",
    {
      headers: {
        Authorization: "Basic " + credentials
      }
    }
  );

  const result = await readJson(response);

  if (!response.ok || !result.access_token) {
    throw new Error(
      "Daraja authentication failed: " +
      (result.errorMessage || result.error_description || "Check credentials.")
    );
  }

  return result.access_token;
}

async function queryStkPayment(
  apiOrigin,
  token,
  shortcode,
  passkey,
  checkoutRequestId
) {
  const timestamp = darajaTimestamp();

  const password = btoa(
    shortcode + passkey + timestamp
  );

  const response = await fetch(
    apiOrigin + "/mpesa/stkpushquery/v1/query",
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
        CheckoutRequestID: checkoutRequestId
      })
    }
  );

  const result = await readJson(response);

  if (!response.ok) {
    throw new Error(
      result.errorMessage ||
      result.ResponseDescription ||
      "Safaricom payment query failed."
    );
  }

  return result;
}

async function queryStkPayment(
  apiOrigin,
  token,
  shortcode,
  passkey,
  checkoutRequestId
) {
  const timestamp = darajaTimestamp();

  const password = btoa(
    shortcode + passkey + timestamp
  );

  const response = await fetch(
    apiOrigin + "/mpesa/stkpushquery/v1/query",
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
        CheckoutRequestID: checkoutRequestId
      })
    }
  );

  const result = await readJson(response);

  if (!response.ok) {
    throw new Error(
      result.errorMessage ||
      result.ResponseDescription ||
      "Safaricom payment query failed."
    );
  }

  return result;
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
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === "/api/health") {
      try {
        await env.DB.prepare("SELECT 1").first();

        return respond({
          status: "success",
          message: "COMMUNITY FREE WiFi database connected."
        });
      } catch (error) {
        return respond({
          status: "error",
          message: "Database connection failed."
        }, 500);
      }
    }

    if (url.pathname === "/api/packages" && request.method === "GET") {
      try {
        const result = await env.DB.prepare(
          "SELECT id, name, price, duration_minutes FROM packages ORDER BY id"
        ).all();

        return respond(result.results);
      } catch (error) {
        return respond({
          status: "error",
          message: "Could not load packages."
        }, 500);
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

    if (url.pathname === "/api/payment/create" && request.method === "POST") {
      let paymentId = null;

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

        const token = await getAccessToken(
  env,
  SANDBOX_API_ORIGIN,
  env.MPESA_CONSUMER_KEY,
  env.MPESA_CONSUMER_SECRET
);
        const timestamp = darajaTimestamp();
        const shortcode = String(env.MPESA_SHORTCODE);
        const password = btoa(
          shortcode + env.MPESA_PASSKEY + timestamp
        );

        const stkResponse = await fetch(
          SANDBOX_API_ORIGIN + "/mpesa/stkpush/v1/processrequest",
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
              AccountReference: "COMMUNITY",
              TransactionDesc: "WiFi " + selectedPackage.name
            })
          }
        );

        const stkResult = await readJson(stkResponse);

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
          message: "STK Push sent. Check your phone and enter your M-Pesa PIN."
        });

      } catch (error) {
        if (paymentId) {
          try {
            await env.DB.prepare(
              "UPDATE payments SET result_desc = ? WHERE id = ?"
            ).bind(error.message, paymentId).run();
          } catch {}
        }

        return respond({
          status: "error",
          message: error.message || "Could not start payment."
        }, 400);
      }
    }

    if (url.pathname === "/api/mpesa/callback" && request.method === "POST") {
      try {
        const body = await request.json();
        const callback = body?.Body?.stkCallback;

        if (!callback?.CheckoutRequestID) {
          return respond({
            ResultCode: 1,
            ResultDesc: "Invalid callback."
          }, 400);
        }

        const checkoutId = callback.CheckoutRequestID;

        if (Number(callback.ResultCode) === 0) {
          const metadata = callback.CallbackMetadata?.Item || [];
          const getItem = name =>
            metadata.find(item => item.Name === name)?.Value ?? null;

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
            getItem("MpesaReceiptNumber"),
            String(callback.ResultCode),
            callback.ResultDesc || "Payment successful",
            getItem("TransactionDate") ?
              String(getItem("TransactionDate")) : null,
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
            callback.ResultDesc || "Payment not completed.",
            checkoutId
          ).run();
        }

        return respond({
          ResultCode: 0,
          ResultDesc: "Callback received."
        });

      } catch (error) {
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
