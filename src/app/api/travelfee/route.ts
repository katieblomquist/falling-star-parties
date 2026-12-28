import { NextRequest, NextResponse } from "next/server";
import { calculateTravelFee, validLatLng } from "@/lib/travelFee";

export async function GET(request: NextRequest) {
    const { searchParams } = new URL(request.url);
    const latParam = searchParams.get("lat");
    const lngParam = searchParams.get("lng");
    const captchaToken = searchParams.get("captchaToken");

    if (!captchaToken) {
        return NextResponse.json(
            { error: "Missing captcha token" },
            { status: 400 }
        );
    }

    const recaptchaSecret = process.env.RECAPTCHA_V3_SECRET_KEY;
    if (!recaptchaSecret) {
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }

    const recaptchaRes = await fetch(
        `https://www.google.com/recaptcha/api/siteverify?secret=${recaptchaSecret}&response=${captchaToken}`,
        { method: "POST" }
    );
    if (!recaptchaRes.ok) {
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
    const recaptchaData = await recaptchaRes.json();
    if (!recaptchaData.success || recaptchaData.score < 0.5) {
        return NextResponse.json({ error: "CAPTCHA verification failed." }, { status: 403 });
    }

    if (!latParam || !lngParam) {
        return NextResponse.json(
            { error: "Missing required query parameters: lat, lng" },
            { status: 400 }
        );
    }

    const clientLat = latParam.trim() ? Number(latParam) : NaN;
    const clientLng = lngParam.trim() ? Number(lngParam) : NaN;

    if (!validLatLng({ lat: clientLat, lng: clientLng })) {
        return NextResponse.json(
            { error: "Invalid lat/lng values" },
            { status: 400 }
        );
    }

    try {
        return NextResponse.json(await calculateTravelFee({ lat: clientLat, lng: clientLng }));
    } catch {
        return NextResponse.json({ error: "Failed to calculate travel fee" }, { status: 500 });
    }
}
