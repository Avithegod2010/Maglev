package android.text;

/** The unit-test stand-in for the platform's TextUtils, whose stub answers false for everything. */
public final class TextUtils {
    private TextUtils() {}

    public static boolean isEmpty(CharSequence s) {
        return s == null || s.length() == 0;
    }
}
